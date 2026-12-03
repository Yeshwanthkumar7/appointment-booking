import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { DateTime } from 'luxon';
import { createApp } from '../src/app.js';
import * as emailQueueModule from '../src/lib/email-queue.js';
import {
  closeEmailQueue,
  getEmailQueue,
  reminderJobId,
} from '../src/lib/email-queue.js';
import { startApiRuntime } from '../src/lib/runtime.js';
import { processEmailJob, recoverDueReminders, startEmailWorker } from '../src/lib/email-worker.js';
import {
  consoleEmailTransport,
  renderBookingEmail,
  setEmailTransport,
  type RenderedEmail,
} from '../src/lib/mailer.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';

const createdEmails: string[] = [];

async function registerAgent(
  app: ReturnType<typeof createApp>,
  role: 'OWNER' | 'CUSTOMER',
  prefix: string,
) {
  const agent = request.agent(app);
  const csrfRes = await agent.get('/api/auth/csrf');
  const csrfToken = csrfRes.body.csrfToken as string;
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
  createdEmails.push(email);

  const regRes = await agent
    .post('/api/auth/register')
    .set('x-csrf-token', csrfToken)
    .send({
      name: `${prefix} User`,
      email,
      password: 'StrongPassword123!',
      role,
    });
  expect(regRes.status).toBe(201);

  return { agent, csrfToken, user: regRes.body.user as { id: string; email: string } };
}

describe('Phase 6: Email Notifications & BullMQ Worker', () => {
  const app = createApp();
  let owner: Awaited<ReturnType<typeof registerAgent>>;
  let customer: Awaited<ReturnType<typeof registerAgent>>;
  let serviceId: string;
  let businessId: string;

  beforeAll(async () => {
    owner = await registerAgent(app, 'OWNER', 'p6-owner');
    customer = await registerAgent(app, 'CUSTOMER', 'p6-cust');

    const bizRes = await owner.agent
      .post('/api/businesses')
      .set('x-csrf-token', owner.csrfToken)
      .send({
        name: 'Phase 6 Clinic',
        slug: `p6-clinic-${Date.now()}`,
        timezone: 'Asia/Kolkata',
      });
    expect(bizRes.status).toBe(201);
    businessId = bizRes.body.business.id;

    const svcRes = await owner.agent
      .post('/api/services')
      .set('x-csrf-token', owner.csrfToken)
      .send({ name: 'Wellness Check', durationMin: 30, price: 750 });
    expect(svcRes.status).toBe(201);
    serviceId = svcRes.body.service.id;

    const availRes = await owner.agent
      .put('/api/availability')
      .set('x-csrf-token', owner.csrfToken)
      .send({
        intervals: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          startTime: '00:00',
          endTime: '24:00',
        })),
      });
    expect(availRes.status).toBe(200);

    await getEmailQueue().obliterate({ force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setEmailTransport(consoleEmailTransport);
  });

  afterAll(async () => {
    setEmailTransport(consoleEmailTransport);
    await getEmailQueue().obliterate({ force: true }).catch(() => undefined);
    await closeEmailQueue();
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({
        where: { email: { in: createdEmails } },
      });
    }
    await prisma.$disconnect();
    if (redis.status !== 'end') {
      await redis.quit().catch(() => undefined);
    }
  });

  it('escapes HTML and strips header breaks from user-entered fields in emails', () => {
    const rendered = renderBookingEmail('booking-confirmation', {
      bookingId: 'b-1',
      customerName: '<script>alert("xss")</script>',
      customerEmail: 'user@example.com\r\nBcc: evil@example.com',
      businessName: 'Glow & "Shine"\r\nSubject: Fake',
      businessTimezone: 'Asia/Kolkata',
      serviceName: '<img src=x onerror=alert(1)>',
      durationMin: 30,
      price: 500,
      startsAt: new Date('2027-06-01T04:30:00.000Z'),
      endsAt: new Date('2027-06-01T05:00:00.000Z'),
    });

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).not.toContain('<img');
    expect(rendered.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(rendered.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(rendered.html).toContain('Glow &amp; &quot;Shine&quot;');
    expect(rendered.subject).not.toMatch(/[\r\n]/);
    expect(rendered.to).not.toMatch(/[\r\n]/);
  });

  it('still succeeds booking, rescheduling, and cancelling when email queueing fails', async () => {
    const spyQueue = vi.spyOn(emailQueueModule.getEmailQueue(), 'add').mockRejectedValue(
      new Error('Simulated Redis outage'),
    );

    const slot1 = DateTime.now().setZone('Asia/Kolkata').plus({ days: 2 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 }).toUTC();
    const slot2 = DateTime.now().setZone('Asia/Kolkata').plus({ days: 2 }).set({ hour: 11, minute: 0, second: 0, millisecond: 0 }).toUTC();

    const createRes = await customer.agent
      .post('/api/bookings')
      .set('x-csrf-token', customer.csrfToken)
      .send({ serviceId, startsAt: slot1.toISO() });
    expect(createRes.status).toBe(201);
    const bookingId = createRes.body.booking.id as string;

    const reschedRes = await customer.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customer.csrfToken)
      .send({ startsAt: slot2.toISO() });
    expect(reschedRes.status).toBe(200);

    const cancelRes = await customer.agent
      .patch(`/api/bookings/${bookingId}/cancel`)
      .set('x-csrf-token', customer.csrfToken);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.booking.status).toBe('cancelled');

    expect(spyQueue).toHaveBeenCalled();
  });

  it('schedules, replaces on reschedule, removes when <24h or cancelled, and blocks stale reminders', async () => {
    const queue = getEmailQueue();
    await queue.obliterate({ force: true });

    // 1. Booking > 24h in future -> confirmation + delayed reminder queued
    const start48h = DateTime.now()
      .setZone('Asia/Kolkata')
      .plus({ days: 3 })
      .set({ hour: 10, minute: 0, second: 0, millisecond: 0 })
      .toUTC();

    const createRes = await customer.agent
      .post('/api/bookings')
      .set('x-csrf-token', customer.csrfToken)
      .send({ serviceId, startsAt: start48h.toISO() });
    expect(createRes.status).toBe(201);
    const bookingId = createRes.body.booking.id as string;

    const initialReminder = await queue.getJob(reminderJobId(bookingId));
    expect(initialReminder).toBeDefined();
    expect(initialReminder?.data).toMatchObject({
      type: 'booking-reminder',
      bookingId,
      expectedStartsAt: start48h.toISO(),
    });

    // 2. Reschedule to another > 24h slot -> old reminder replaced with new expectedStartsAt
    const start72h = DateTime.now()
      .setZone('Asia/Kolkata')
      .plus({ days: 4 })
      .set({ hour: 14, minute: 0, second: 0, millisecond: 0 })
      .toUTC();

    const reschedFar = await customer.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customer.csrfToken)
      .send({ startsAt: start72h.toISO() });
    expect(reschedFar.status).toBe(200);

    const updatedReminder = await queue.getJob(reminderJobId(bookingId));
    expect(updatedReminder?.data).toMatchObject({
      type: 'booking-reminder',
      bookingId,
      expectedStartsAt: start72h.toISO(),
    });

    // Even if the old reminder job payload ran manually, worker sees TIME_CHANGED and skips sending
    const sentEmails: RenderedEmail[] = [];
    setEmailTransport({
      async send(email) {
        sentEmails.push(email);
      },
    });

    const staleCheck = await processEmailJob({
      type: 'booking-reminder',
      bookingId,
      expectedStartsAt: start48h.toISO()!,
    });
    expect(staleCheck).toEqual({ sent: false, reason: 'TIME_CHANGED' });
    expect(sentEmails).toHaveLength(0);

    // 3. Reschedule to < 24h away -> skips reminder & removes old reminder job
    const start6h = DateTime.now()
      .plus({ hours: 6 })
      .startOf('hour')
      .plus({ hours: 1 })
      .toUTC();

    const reschedNear = await customer.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customer.csrfToken)
      .send({ startsAt: start6h.toISO() });
    expect(reschedNear.status).toBe(200);

    const nearReminderJob = await queue.getJob(reminderJobId(bookingId));
    expect(nearReminderJob).toBeUndefined();

    // 4. Cancel removes any scheduled reminder and blocks stale reminder delivery
    const cancelRes = await customer.agent
      .patch(`/api/bookings/${bookingId}/cancel`)
      .set('x-csrf-token', customer.csrfToken);
    expect(cancelRes.status).toBe(200);

    const cancelledReminderCheck = await processEmailJob({
      type: 'booking-reminder',
      bookingId,
      expectedStartsAt: start6h.toISO()!,
    });
    expect(cancelledReminderCheck).toEqual({ sent: false, reason: 'NOT_CONFIRMED' });
    expect(sentEmails).toHaveLength(0);
  });

  it('prevents duplicate reminders on retries/restarts and retries transient transport failures', async () => {
    const start48h = DateTime.now()
      .setZone('Asia/Kolkata')
      .plus({ days: 5 })
      .set({ hour: 12, minute: 0, second: 0, millisecond: 0 })
      .toUTC();

    const createRes = await customer.agent
      .post('/api/bookings')
      .set('x-csrf-token', customer.csrfToken)
      .send({ serviceId, startsAt: start48h.toISO() });
    expect(createRes.status).toBe(201);
    const bookingId = createRes.body.booking.id as string;

    let attempts = 0;
    const delivered: RenderedEmail[] = [];
    setEmailTransport({
      async send(email) {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('Transient mail server timeout');
        }
        delivered.push(email);
      },
    });

    // Attempt 1 fails -> throws and resets reminderSentAt back to null so retry can proceed
    await expect(
      processEmailJob({
        type: 'booking-reminder',
        bookingId,
        expectedStartsAt: start48h.toISO()!,
      }),
    ).rejects.toThrow('Transient mail server timeout');

    const afterFail = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(afterFail?.reminderSentAt).toBeNull();

    // Attempt 2 succeeds and sets reminderSentAt
    const secondTry = await processEmailJob({
      type: 'booking-reminder',
      bookingId,
      expectedStartsAt: start48h.toISO()!,
    });
    expect(secondTry).toEqual({ sent: true });
    expect(delivered).toHaveLength(1);

    const afterSuccess = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(afterSuccess?.reminderSentAt).not.toBeNull();

    // Attempt 3 (simulating restart or duplicate job) does NOT send a duplicate
    const duplicateTry = await processEmailJob({
      type: 'booking-reminder',
      bookingId,
      expectedStartsAt: start48h.toISO()!,
    });
    expect(duplicateTry).toEqual({ sent: false, reason: 'ALREADY_SENT' });
    expect(delivered).toHaveLength(1);
  });

  it('processes real BullMQ worker jobs and recovers missed due reminders', async () => {
    const queue = getEmailQueue();
    await queue.obliterate({ force: true });

    const delivered: RenderedEmail[] = [];
    setEmailTransport({
      async send(email) {
        delivered.push(email);
      },
    });

    // Create a booking created 30h before start, now 12h away, with no queued job (missed queue)
    const now = new Date();
    const startsAt = new Date(now.getTime() + 12 * 60 * 60 * 1000);
    const endsAt = new Date(startsAt.getTime() + 30 * 60 * 1000);
    const createdAt = new Date(now.getTime() - 18 * 60 * 60 * 1000);

    const missedBooking = await prisma.booking.create({
      data: {
        businessId,
        serviceId,
        customerId: customer.user.id,
        startsAt,
        endsAt,
        createdAt,
        status: 'confirmed',
        reminderSentAt: null,
      },
    });

    const recovery = await recoverDueReminders(now);
    expect(recovery.recoveredDue).toBeGreaterThanOrEqual(1);

    // Also add a confirmation job and run the real BullMQ worker
    await queue.add('booking-confirmation', {
      type: 'booking-confirmation',
      bookingId: missedBooking.id,
    });

    const handle = startEmailWorker({ runRecoveryInterval: false });
    try {
      // Wait up to 4 seconds for BullMQ worker to process both jobs
      const deadline = Date.now() + 4000;
      while (delivered.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(delivered.some((e) => e.type === 'booking-reminder' && e.bookingId === missedBooking.id)).toBe(true);
      expect(delivered.some((e) => e.type === 'booking-confirmation' && e.bookingId === missedBooking.id)).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it('does not hang booking creation if BullMQ/Redis stalls indefinitely', async () => {
    vi.spyOn(emailQueueModule.getEmailQueue(), 'add').mockImplementation(
      () => new Promise(() => undefined),
    );

    const slot = DateTime.now()
      .setZone('Asia/Kolkata')
      .plus({ days: 6 })
      .set({ hour: 15, minute: 0, second: 0, millisecond: 0 })
      .toUTC();

    const startMs = Date.now();
    const res = await customer.agent
      .post('/api/bookings')
      .set('x-csrf-token', customer.csrfToken)
      .send({ serviceId, startsAt: slot.toISO() });

    expect(res.status).toBe(201);
    expect(Date.now() - startMs).toBeLessThan(3500);
  });

  it('keeps separate worker as default and runs embedded worker with graceful shutdown when RUN_WORKER=true', async () => {
    const defaultRuntime = await startApiRuntime({
      port: 0,
      runWorker: false,
      disconnectOnShutdown: false,
    });
    try {
      expect(defaultRuntime.workerHandle).toBeNull();
      expect(defaultRuntime.server.listening).toBe(true);
    } finally {
      await defaultRuntime.shutdown('SIGTERM');
    }
    expect(defaultRuntime.server.listening).toBe(false);

    const delivered: RenderedEmail[] = [];
    setEmailTransport({
      async send(email) {
        delivered.push(email);
      },
    });

    await getEmailQueue().obliterate({ force: true });
    const runtime = await startApiRuntime({
      port: 0,
      runWorker: true,
      disconnectOnShutdown: false,
    });

    try {
      expect(runtime.workerHandle).not.toBeNull();
      expect(runtime.server.listening).toBe(true);

      const address = runtime.server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(healthRes.status).toBe(200);

      const booking = await prisma.booking.findFirst({
        where: { businessId },
        orderBy: { createdAt: 'desc' },
      });
      expect(booking).not.toBeNull();

      await getEmailQueue().add('booking-confirmation', {
        type: 'booking-confirmation',
        bookingId: booking!.id,
      });

      const deadline = Date.now() + 4000;
      while (delivered.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(delivered.some((e) => e.type === 'booking-confirmation' && e.bookingId === booking!.id)).toBe(true);
    } finally {
      await runtime.shutdown('SIGTERM');
      // Calling shutdown a second time must be idempotent
      await runtime.shutdown('SIGINT');
    }

    expect(runtime.server.listening).toBe(false);
  });
});
