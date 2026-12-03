import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { DateTime } from 'luxon';
import { createApp } from '../src/app.js';
import { closeEmailQueue } from '../src/lib/email-queue.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { computeOpenSlots } from '../src/lib/slots.js';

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

describe('Phase 4: Slot Calculation & Booking Lifecycle', () => {
  const app = createApp();

  let ownerA: Awaited<ReturnType<typeof registerAgent>>;
  let ownerB: Awaited<ReturnType<typeof registerAgent>>;
  let customerA: Awaited<ReturnType<typeof registerAgent>>;
  let customerB: Awaited<ReturnType<typeof registerAgent>>;

  let bizASlug: string;
  let bizAId: string;
  let service30Id: string;
  let service60Id: string;

  beforeAll(async () => {
    ownerA = await registerAgent(app, 'OWNER', 'p4-owner-a');
    ownerB = await registerAgent(app, 'OWNER', 'p4-owner-b');
    customerA = await registerAgent(app, 'CUSTOMER', 'p4-cust-a');
    customerB = await registerAgent(app, 'CUSTOMER', 'p4-cust-b');

    bizASlug = `p4-studio-${Date.now()}`;
    const bizRes = await ownerA.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        name: 'Phase 4 Studio',
        slug: bizASlug,
        timezone: 'Asia/Kolkata',
        category: 'Salon',
      });
    expect(bizRes.status).toBe(201);
    bizAId = bizRes.body.business.id;

    // Owner B business for cross-owner booking isolation checks
    const bizBRes = await ownerB.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerB.csrfToken)
      .send({
        name: 'Phase 4 Other Clinic',
        slug: `p4-other-${Date.now()}`,
        timezone: 'Asia/Kolkata',
      });
    expect(bizBRes.status).toBe(201);

    const svc30Res = await ownerA.agent
      .post('/api/services')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({ name: 'Quick Trim', durationMin: 30, price: 400 });
    expect(svc30Res.status).toBe(201);
    service30Id = svc30Res.body.service.id;

    const svc60Res = await ownerA.agent
      .post('/api/services')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({ name: 'Full Styling', durationMin: 60, price: 900 });
    expect(svc60Res.status).toBe(201);
    service60Id = svc60Res.body.service.id;

    // Set working hours: Mon(1)-Sat(6) 09:00-18:00, plus Wednesday(3) midnight boundary test hours
    const availRes = await ownerA.agent
      .put('/api/availability')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        intervals: [
          { weekday: 1, startTime: '09:00', endTime: '18:00' },
          { weekday: 2, startTime: '09:00', endTime: '18:00' },
          { weekday: 3, startTime: '00:00', endTime: '02:00' },
          { weekday: 3, startTime: '09:00', endTime: '18:00' },
          { weekday: 3, startTime: '23:00', endTime: '24:00' },
          { weekday: 4, startTime: '09:00', endTime: '18:00' },
          { weekday: 5, startTime: '09:00', endTime: '18:00' },
          { weekday: 6, startTime: '09:00', endTime: '18:00' },
        ],
      });
    expect(availRes.status).toBe(200);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({
        where: { email: { in: createdEmails } },
      });
    }
    await closeEmailQueue();
    await prisma.$disconnect();
    if (redis.status !== 'end') {
      await redis.quit().catch(() => undefined);
    }
  });

  it('computes 15-minute slots fitting before closing and excludes past slots', async () => {
    // 2027-04-05 is Monday in Asia/Kolkata
    const res = await request(app).get(
      `/api/businesses/${bizASlug}/slots?serviceId=${service60Id}&date=2027-04-05`,
    );
    expect(res.status).toBe(200);
    const slots = res.body.slots as Array<{ localStart: string; localEnd: string }>;
    expect(slots[0]).toMatchObject({ localStart: '09:00', localEnd: '10:00' });
    // 60-minute service closing at 18:00 -> last valid start is 17:00
    expect(slots[slots.length - 1]).toMatchObject({ localStart: '17:00', localEnd: '18:00' });

    // Sunday (weekday 0) is closed
    const sundayRes = await request(app).get(
      `/api/businesses/${bizASlug}/slots?serviceId=${service60Id}&date=2027-04-04`,
    );
    expect(sundayRes.status).toBe(200);
    expect(sundayRes.body.slots).toEqual([]);
  });

  it('allows only one winner in truly parallel requests for the same and partially overlapping slots across services', async () => {
    // Same exact slot (10:00-10:30 IST on 2027-04-05)
    const sameSlotIso = DateTime.fromISO('2027-04-05T10:00:00', { zone: 'Asia/Kolkata' })
      .toUTC()
      .toISO()!;

    const [r1, r2] = await Promise.all([
      customerA.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerA.csrfToken)
        .send({ serviceId: service30Id, startsAt: sameSlotIso }),
      customerB.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerB.csrfToken)
        .send({ serviceId: service30Id, startsAt: sameSlotIso }),
    ]);

    const sameStatuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(sameStatuses).toEqual([201, 409]);

    // Partially overlapping slots across different services:
    // - 11:00-12:00 (60m)
    // - 11:15-12:15 (60m)
    // - 11:30-12:00 (30m)
    const t1100 = DateTime.fromISO('2027-04-05T11:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const t1115 = DateTime.fromISO('2027-04-05T11:15:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const t1130 = DateTime.fromISO('2027-04-05T11:30:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;

    const overlappingResults = await Promise.all([
      customerA.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerA.csrfToken)
        .send({ serviceId: service60Id, startsAt: t1100 }),
      customerB.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerB.csrfToken)
        .send({ serviceId: service60Id, startsAt: t1115 }),
      customerA.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerA.csrfToken)
        .send({ serviceId: service30Id, startsAt: t1130 }),
    ]);

    const overlapStatuses = overlappingResults.map((r) => r.status).sort((a, b) => a - b);
    expect(overlapStatuses).toEqual([201, 409, 409]);
    for (const r of overlappingResults.filter((res) => res.status === 409)) {
      expect(r.body.error.code).toBe('SLOT_TAKEN');
    }

    // Adjacent back-to-back bookings (14:00-14:30 and 14:30-15:00) both succeed
    const t1400 = DateTime.fromISO('2027-04-05T14:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const t1430 = DateTime.fromISO('2027-04-05T14:30:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const [adj1, adj2] = await Promise.all([
      customerA.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerA.csrfToken)
        .send({ serviceId: service30Id, startsAt: t1400 }),
      customerB.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerB.csrfToken)
        .send({ serviceId: service30Id, startsAt: t1430 }),
    ]);
    expect(adj1.status).toBe(201);
    expect(adj2.status).toBe(201);
  });

  it('reschedules without conflicting with its own old slot, resets reminderSentAt, and keeps original on failure', async () => {
    // Tuesday 2027-04-06
    const start1000 = DateTime.fromISO('2027-04-06T10:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const start1015 = DateTime.fromISO('2027-04-06T10:15:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const start1500 = DateTime.fromISO('2027-04-06T15:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;

    const b1Res = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service60Id, startsAt: start1000 });
    expect(b1Res.status).toBe(201);
    const bookingId = b1Res.body.booking.id as string;

    // Simulate reminder already sent before reschedule
    await prisma.booking.update({
      where: { id: bookingId },
      data: { reminderSentAt: new Date('2027-04-05T10:00:00.000Z') },
    });

    // Customer B books 15:00-16:00 on the same day
    const b2Res = await customerB.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerB.csrfToken)
      .send({ serviceId: service60Id, startsAt: start1500 });
    expect(b2Res.status).toBe(201);

    // Slot picker with excludeBookingId shows 10:15 as open for owning customer, but NOT without excludeBookingId
    const withoutExclude = await customerA.agent.get(
      `/api/businesses/${bizASlug}/slots?serviceId=${service60Id}&date=2027-04-06`,
    );
    expect(
      (withoutExclude.body.slots as Array<{ localStart: string }>).some((s) => s.localStart === '10:15'),
    ).toBe(false);

    const withExclude = await customerA.agent.get(
      `/api/businesses/${bizASlug}/slots?serviceId=${service60Id}&date=2027-04-06&excludeBookingId=${bookingId}`,
    );
    expect(
      (withExclude.body.slots as Array<{ localStart: string }>).some((s) => s.localStart === '10:15'),
    ).toBe(true);

    // Reschedule to 10:15-11:15 (overlaps own old 10:00-11:00 slot) -> succeeds & resets reminderSentAt
    const reschedOk = await customerA.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customerA.csrfToken)
      .send({ startsAt: start1015 });
    expect(reschedOk.status).toBe(200);
    expect(new Date(reschedOk.body.booking.startsAt).toISOString()).toBe(new Date(start1015).toISOString());
    expect(reschedOk.body.booking.reminderSentAt).toBeNull();

    // Failed reschedule (overlapping Customer B's 15:00 slot) returns 409 and keeps 10:15 booking intact
    const start1430 = DateTime.fromISO('2027-04-06T14:30:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const reschedFail = await customerA.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customerA.csrfToken)
      .send({ startsAt: start1430 });
    expect(reschedFail.status).toBe(409);

    const unchanged = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(unchanged?.startsAt.toISOString()).toBe(new Date(start1015).toISOString());
    expect(unchanged?.status).toBe('confirmed');
  });

  it('enforces the 2-hour customer cutoff for reschedule and cancel just before and just after', async () => {
    // Pick the next open day within 48 hours of now so session cookies remain valid
    let targetDay = DateTime.now().setZone('Asia/Kolkata').plus({ days: 1 }).startOf('day');
    if (targetDay.weekday === 7) targetDay = targetDay.plus({ days: 1 });

    const slot1000Utc = targetDay.set({ hour: 10, minute: 0 }).toUTC();
    const slot1200Utc = targetDay.set({ hour: 12, minute: 0 }).toUTC();
    const slot1400Utc = targetDay.set({ hour: 14, minute: 0 }).toUTC();

    const bookRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: slot1000Utc.toISO() });
    expect(bookRes.status).toBe(201);
    const bookingId = bookRes.body.booking.id as string;

    vi.useFakeTimers({ toFake: ['Date'] });

    // 2 hours + 1 second before 10:00 IST -> allowed to reschedule to 12:00 IST
    vi.setSystemTime(slot1000Utc.minus({ hours: 2, seconds: 1 }).toJSDate());
    customerA.csrfToken = (await customerA.agent.get('/api/auth/csrf')).body.csrfToken as string;
    const justBefore = await customerA.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customerA.csrfToken)
      .send({ startsAt: slot1200Utc.toISO() });
    expect(justBefore.status).toBe(200);

    // 1 hour 59 minutes 59 seconds before 12:00 IST -> rejected for both reschedule & cancel
    vi.setSystemTime(slot1200Utc.minus({ hours: 2 }).plus({ seconds: 1 }).toJSDate());
    customerA.csrfToken = (await customerA.agent.get('/api/auth/csrf')).body.csrfToken as string;
    const justAfterResched = await customerA.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customerA.csrfToken)
      .send({ startsAt: slot1400Utc.toISO() });
    expect(justAfterResched.status).toBe(400);
    expect(justAfterResched.body.error.code).toBe('RESCHEDULE_CUTOFF');

    const justAfterCancel = await customerA.agent
      .patch(`/api/bookings/${bookingId}/cancel`)
      .set('x-csrf-token', customerA.csrfToken);
    expect(justAfterCancel.status).toBe(400);
    expect(justAfterCancel.body.error.code).toBe('CANCEL_CUTOFF');
  });

  it('allows owners to mark a booking completed only after its end time', async () => {
    // Pick an open day within 3 days of now so session cookies remain valid
    let targetDay = DateTime.now().setZone('Asia/Kolkata').plus({ days: 2 }).startOf('day');
    if (targetDay.weekday === 7) targetDay = targetDay.plus({ days: 1 });

    const slotStartUtc = targetDay.set({ hour: 10, minute: 0 }).toUTC();
    const slotEndUtc = slotStartUtc.plus({ minutes: 30 });

    const bookRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: slotStartUtc.toISO() });
    expect(bookRes.status).toBe(201);
    const bookingId = bookRes.body.booking.id as string;

    // Customer cannot mark completed
    const custComplete = await customerA.agent
      .patch(`/api/bookings/${bookingId}/complete`)
      .set('x-csrf-token', customerA.csrfToken);
    expect(custComplete.status).toBe(403);

    vi.useFakeTimers({ toFake: ['Date'] });

    // 1 second before endsAt -> rejected
    vi.setSystemTime(slotEndUtc.minus({ seconds: 1 }).toJSDate());
    ownerA.csrfToken = (await ownerA.agent.get('/api/auth/csrf')).body.csrfToken as string;
    const tooEarly = await ownerA.agent
      .patch(`/api/bookings/${bookingId}/complete`)
      .set('x-csrf-token', ownerA.csrfToken);
    expect(tooEarly.status).toBe(400);
    expect(tooEarly.body.error.code).toBe('BOOKING_NOT_ENDED');

    // 1 second after endsAt -> succeeds
    vi.setSystemTime(slotEndUtc.plus({ seconds: 1 }).toJSDate());
    const completed = await ownerA.agent
      .patch(`/api/bookings/${bookingId}/complete`)
      .set('x-csrf-token', ownerA.csrfToken);
    expect(completed.status).toBe(200);
    expect(completed.body.booking.status).toBe('completed');
  });

  it('blocks booking and rescheduling of inactive services', async () => {
    const tempSvcRes = await ownerA.agent
      .post('/api/services')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({ name: 'Temporary Package', durationMin: 30, price: 500 });
    expect(tempSvcRes.status).toBe(201);
    const tempSvcId = tempSvcRes.body.service.id as string;

    // Book while active
    const slot1 = DateTime.fromISO('2027-04-10T10:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const slot2 = DateTime.fromISO('2027-04-10T11:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const bookRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: tempSvcId, startsAt: slot1 });
    expect(bookRes.status).toBe(201);
    const bookingId = bookRes.body.booking.id as string;

    // Owner deactivates the service
    const deactivate = await ownerA.agent
      .delete(`/api/services/${tempSvcId}`)
      .set('x-csrf-token', ownerA.csrfToken);
    expect(deactivate.status).toBe(200);

    // Slots endpoint rejects inactive service
    const slotsRes = await request(app).get(
      `/api/businesses/${bizASlug}/slots?serviceId=${tempSvcId}&date=2027-04-10`,
    );
    expect(slotsRes.status).toBe(400);
    expect(slotsRes.body.error.code).toBe('SERVICE_INACTIVE');

    // New booking rejects inactive service
    const newBook = await customerB.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerB.csrfToken)
      .send({ serviceId: tempSvcId, startsAt: slot2 });
    expect(newBook.status).toBe(400);
    expect(newBook.body.error.code).toBe('SERVICE_INACTIVE');

    // Rescheduling existing booking of deactivated service is also rejected
    const resched = await customerA.agent
      .patch(`/api/bookings/${bookingId}/reschedule`)
      .set('x-csrf-token', customerA.csrfToken)
      .send({ startsAt: slot2 });
    expect(resched.status).toBe(400);
    expect(resched.body.error.code).toBe('SERVICE_INACTIVE');
  });

  it('rejects past times, outside working hours, and off-15-minute-grid requests sent directly to the API', async () => {
    const pastIso = DateTime.now().minus({ hours: 1 }).toUTC().toISO()!;
    const pastRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: pastIso });
    expect(pastRes.status).toBe(400);
    expect(pastRes.body.error.code).toBe('PAST_SLOT');

    // Off 15-min grid (10:07 IST)
    const offGridIso = DateTime.fromISO('2027-04-12T10:07:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const offGridRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: offGridIso });
    expect(offGridRes.status).toBe(400);
    expect(offGridRes.body.error.code).toBe('INVALID_SLOT_GRID');

    // Before opening (08:00 IST)
    const earlyIso = DateTime.fromISO('2027-04-12T08:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const earlyRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: earlyIso });
    expect(earlyRes.status).toBe(400);
    expect(earlyRes.body.error.code).toBe('OUTSIDE_WORKING_HOURS');

    // Exceeds closing time (17:45 IST for 30-min service when closing is 18:00 IST)
    const lateIso = DateTime.fromISO('2027-04-12T17:45:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const lateRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: lateIso });
    expect(lateRes.status).toBe(400);
    expect(lateRes.body.error.code).toBe('OUTSIDE_WORKING_HOURS');

    // Closed day (Sunday 2027-04-11)
    const sundayIso = DateTime.fromISO('2027-04-11T10:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const sundayRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: sundayIso });
    expect(sundayRes.status).toBe(400);
    expect(sundayRes.body.error.code).toBe('OUTSIDE_WORKING_HOURS');
  });

  it('handles Asia/Kolkata date boundaries accurately against UTC storage', async () => {
    // Wednesday 2027-05-12 00:30 IST = 2027-05-11T19:00:00.000Z (previous UTC day)
    const istMidnightPlus30 = DateTime.fromISO('2027-05-12T00:30:00', { zone: 'Asia/Kolkata' }).toUTC();
    expect(istMidnightPlus30.toISODate()).toBe('2027-05-11');

    const slotsBefore = await request(app).get(
      `/api/businesses/${bizASlug}/slots?serviceId=${service30Id}&date=2027-05-12`,
    );
    expect(slotsBefore.status).toBe(200);
    const localStartsBefore = (slotsBefore.body.slots as Array<{ localStart: string }>).map(
      (s) => s.localStart,
    );
    expect(localStartsBefore).toContain('00:30');
    expect(localStartsBefore).toContain('23:30');

    const bookRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: istMidnightPlus30.toISO() });
    expect(bookRes.status).toBe(201);
    const bookingId = bookRes.body.booking.id as string;

    // Stored in UTC on 2027-05-11T19:00:00.000Z
    expect(new Date(bookRes.body.booking.startsAt).toISOString()).toBe('2027-05-11T19:00:00.000Z');

    // Removed from 2027-05-12 IST slots (00:15 overlaps 00:30-01:00 too)
    const slotsAfter = await request(app).get(
      `/api/businesses/${bizASlug}/slots?serviceId=${service30Id}&date=2027-05-12`,
    );
    const localStartsAfter = (slotsAfter.body.slots as Array<{ localStart: string }>).map(
      (s) => s.localStart,
    );
    expect(localStartsAfter).not.toContain('00:30');
    expect(localStartsAfter).not.toContain('00:15');
    expect(localStartsAfter).toContain('00:00');
    expect(localStartsAfter).toContain('01:00');

    // Owner querying date=2027-05-12 in Asia/Kolkata sees the booking; date=2027-05-11 does not
    const ownerMay12 = await ownerA.agent.get('/api/bookings?date=2027-05-12');
    expect(ownerMay12.status).toBe(200);
    expect((ownerMay12.body.bookings as Array<{ id: string }>).some((b) => b.id === bookingId)).toBe(
      true,
    );

    const ownerMay11 = await ownerA.agent.get('/api/bookings?date=2027-05-11');
    expect(ownerMay11.status).toBe(200);
    expect((ownerMay11.body.bookings as Array<{ id: string }>).some((b) => b.id === bookingId)).toBe(
      false,
    );
  });

  it('prevents customers and owners from viewing or modifying bookings that are not theirs', async () => {
    const slotUtc = DateTime.fromISO('2027-04-13T10:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;
    const slotAlt = DateTime.fromISO('2027-04-13T11:00:00', { zone: 'Asia/Kolkata' }).toUTC().toISO()!;

    const bookRes = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: slotUtc });
    expect(bookRes.status).toBe(201);
    const bookingId = bookRes.body.booking.id as string;

    // Customer B cannot view, reschedule, or cancel Customer A's booking
    expect((await customerB.agent.get(`/api/bookings/${bookingId}`)).status).toBe(403);
    expect(
      (
        await customerB.agent
          .patch(`/api/bookings/${bookingId}/reschedule`)
          .set('x-csrf-token', customerB.csrfToken)
          .send({ startsAt: slotAlt })
      ).status,
    ).toBe(403);
    expect(
      (
        await customerB.agent
          .patch(`/api/bookings/${bookingId}/cancel`)
          .set('x-csrf-token', customerB.csrfToken)
      ).status,
    ).toBe(403);

    const custBList = await customerB.agent.get('/api/bookings');
    expect((custBList.body.bookings as Array<{ id: string }>).some((b) => b.id === bookingId)).toBe(
      false,
    );

    // Owner B cannot view, cancel, or complete Owner A's booking
    expect((await ownerB.agent.get(`/api/bookings/${bookingId}`)).status).toBe(403);
    expect(
      (
        await ownerB.agent
          .patch(`/api/bookings/${bookingId}/cancel`)
          .set('x-csrf-token', ownerB.csrfToken)
      ).status,
    ).toBe(403);
    expect(
      (
        await ownerB.agent
          .patch(`/api/bookings/${bookingId}/complete`)
          .set('x-csrf-token', ownerB.csrfToken)
      ).status,
    ).toBe(403);

    const ownerBList = await ownerB.agent.get('/api/bookings');
    expect(
      (ownerBList.body.bookings as Array<{ id: string }>).some((b) => b.id === bookingId),
    ).toBe(false);

    // Owner A can view and cancel their own business's booking
    const ownerAList = await ownerA.agent.get('/api/bookings');
    expect(
      (ownerAList.body.bookings as Array<{ id: string }>).some((b) => b.id === bookingId),
    ).toBe(true);
    const ownerCancel = await ownerA.agent
      .patch(`/api/bookings/${bookingId}/cancel`)
      .set('x-csrf-token', ownerA.csrfToken);
    expect(ownerCancel.status).toBe(200);
    expect(ownerCancel.body.booking.status).toBe('cancelled');

    // Clean up bizAId reference check
    expect(bizAId).toBeTruthy();
  });

  it('uses the dedicated test database so development data is untouched', () => {
    expect(process.env.DATABASE_URL).toContain('test');
    expect(process.env.REDIS_URL).toBe(process.env.TEST_REDIS_URL || 'redis://localhost:6379/1');
    expect(process.env.REDIS_URL).not.toMatch(/\/0$/);
  });

  it('serializes simultaneous cancel, reschedule, and complete requests without overwriting or reviving cancelled bookings', async () => {
    // 1. Simultaneous cancel vs complete on a past-ended booking: exactly one wins (200), loser gets 409
    let targetDay = DateTime.now().setZone('Asia/Kolkata').plus({ days: 3 }).startOf('day');
    if (targetDay.weekday === 7) targetDay = targetDay.plus({ days: 1 });
    const startA = targetDay.set({ hour: 15, minute: 0 }).toUTC();
    const endA = startA.plus({ minutes: 30 });

    const b1Res = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: startA.toISO() });
    expect(b1Res.status).toBe(201);
    const b1Id = b1Res.body.booking.id as string;

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(endA.plus({ seconds: 10 }).toJSDate());
    ownerA.csrfToken = (await ownerA.agent.get('/api/auth/csrf')).body.csrfToken as string;

    const [cancelWinOrLose, completeWinOrLose] = await Promise.all([
      ownerA.agent.patch(`/api/bookings/${b1Id}/cancel`).set('x-csrf-token', ownerA.csrfToken),
      ownerA.agent.patch(`/api/bookings/${b1Id}/complete`).set('x-csrf-token', ownerA.csrfToken),
    ]);

    const statuses1 = [cancelWinOrLose.status, completeWinOrLose.status].sort((a, b) => a - b);
    expect(statuses1).toEqual([200, 409]);

    const dbAfter1 = await prisma.booking.findUnique({ where: { id: b1Id } });
    const expectedStatus1 = cancelWinOrLose.status === 200 ? 'cancelled' : 'completed';
    expect(dbAfter1?.status).toBe(expectedStatus1);
    vi.useRealTimers();

    // 2. Simultaneous cancel (owner) and reschedule (customer) on one confirmed booking:
    //    never revives a cancelled booking or leaves stale times on a cancelled booking
    const futureDay = DateTime.now().setZone('Asia/Kolkata').plus({ days: 4 }).startOf('day');
    const safeDay = futureDay.weekday === 7 ? futureDay.plus({ days: 1 }) : futureDay;
    const origStart = safeDay.set({ hour: 10, minute: 0 }).toUTC();
    const newStart = safeDay.set({ hour: 12, minute: 0 }).toUTC();

    const b2Res = await customerA.agent
      .post('/api/bookings')
      .set('x-csrf-token', customerA.csrfToken)
      .send({ serviceId: service30Id, startsAt: origStart.toISO() });
    expect(b2Res.status).toBe(201);
    const b2Id = b2Res.body.booking.id as string;

    ownerA.csrfToken = (await ownerA.agent.get('/api/auth/csrf')).body.csrfToken as string;
    customerA.csrfToken = (await customerA.agent.get('/api/auth/csrf')).body.csrfToken as string;

    const [ownerCancelRes, custReschedRes] = await Promise.all([
      ownerA.agent.patch(`/api/bookings/${b2Id}/cancel`).set('x-csrf-token', ownerA.csrfToken),
      customerA.agent
        .patch(`/api/bookings/${b2Id}/reschedule`)
        .set('x-csrf-token', customerA.csrfToken)
        .send({ startsAt: newStart.toISO() }),
    ]);

    const dbAfter2 = await prisma.booking.findUnique({ where: { id: b2Id } });
    // Owner cancel always succeeds unless it ran after reschedule (in which case both ran while confirmed -> final status is cancelled).
    expect(ownerCancelRes.status).toBe(200);
    expect(dbAfter2?.status).toBe('cancelled');
    if (custReschedRes.status === 409) {
      expect(custReschedRes.body.error.code).toBe('BOOKING_NOT_CONFIRMED');
      expect(dbAfter2?.startsAt.toISOString()).toBe(origStart.toISO());
    } else {
      expect(custReschedRes.status).toBe(200);
    }

    // 3. Attempting to reschedule or complete an already-cancelled booking always fails with 409
    const reviveResched = await customerA.agent
      .patch(`/api/bookings/${b2Id}/reschedule`)
      .set('x-csrf-token', customerA.csrfToken)
      .send({ startsAt: safeDay.set({ hour: 14, minute: 0 }).toUTC().toISO() });
    expect(reviveResched.status).toBe(409);
    expect(reviveResched.body.error.code).toBe('BOOKING_NOT_CONFIRMED');
  });

  it('handles 5 simultaneous overlapping booking requests without PostgreSQL deadlocks', async () => {
    // 2027-04-14 is Wednesday (09:00-18:00)
    const times = ['09:00', '09:15', '09:30', '09:45', '09:30'].map((t) =>
      DateTime.fromISO(`2027-04-14T${t}:00`, { zone: 'Asia/Kolkata' }).toUTC().toISO()!,
    );

    const results = await Promise.all([
      customerA.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerA.csrfToken)
        .send({ serviceId: service60Id, startsAt: times[0] }),
      customerB.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerB.csrfToken)
        .send({ serviceId: service60Id, startsAt: times[1] }),
      customerA.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerA.csrfToken)
        .send({ serviceId: service60Id, startsAt: times[2] }),
      customerB.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerB.csrfToken)
        .send({ serviceId: service30Id, startsAt: times[3] }),
      customerB.agent
        .post('/api/bookings')
        .set('x-csrf-token', customerB.csrfToken)
        .send({ serviceId: service30Id, startsAt: times[4] }),
    ]);

    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
  });

  it('preserves wall-clock working hours across DST spring-forward transitions', () => {
    // 2027-03-14 is US DST spring-forward Sunday (02:00 jumps to 03:00 in America/New_York, UTC-4 after)
    const slots = computeOpenSlots({
      date: '2027-03-14',
      timezone: 'America/New_York',
      durationMin: 60,
      availability: [{ weekday: 0, startTime: '09:00', endTime: '12:00' }],
      confirmedBookings: [],
      now: new Date('2027-03-01T00:00:00.000Z'),
    });

    expect(slots[0]).toMatchObject({
      localStart: '09:00',
      localEnd: '10:00',
      startsAt: '2027-03-14T13:00:00.000Z',
    });
    expect(slots[slots.length - 1]).toMatchObject({
      localStart: '11:00',
      localEnd: '12:00',
    });
  });
});
