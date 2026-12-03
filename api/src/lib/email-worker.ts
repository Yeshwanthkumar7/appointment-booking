import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { BookingStatus } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from './prisma.js';
import {
  createBullMqRedis,
  EMAIL_QUEUE_NAME,
  getEmailQueue,
  isReminderMarkedSkipped,
  REMINDER_LEAD_MS,
  reminderJobId,
  type EmailJobData,
} from './email-queue.js';
import { getEmailTransport, renderBookingEmail } from './mailer.js';

export interface JobProcessResult {
  sent: boolean;
  reason?: string;
}

/**
 * Processes a single BullMQ email job.
 * For reminders, verifies the booking is still confirmed, the start time matches
 * the scheduled job, and atomically claims reminderSentAt to avoid duplicates.
 */
export async function processEmailJob(
  data: EmailJobData,
  now = new Date(),
): Promise<JobProcessResult> {
  const booking = await prisma.booking.findUnique({
    where: { id: data.bookingId },
    include: {
      customer: { select: { name: true, email: true } },
      business: { select: { name: true, timezone: true } },
      service: { select: { name: true, durationMin: true, price: true } },
    },
  });

  if (!booking) {
    return { sent: false, reason: 'BOOKING_NOT_FOUND' };
  }

  const emailPayload = {
    bookingId: booking.id,
    customerName: booking.customer.name,
    customerEmail: booking.customer.email,
    businessName: booking.business.name,
    businessTimezone: booking.business.timezone,
    serviceName: booking.service.name,
    durationMin: booking.service.durationMin,
    price: booking.service.price,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
  };

  if (data.type !== 'booking-reminder') {
    const rendered = renderBookingEmail(data.type, emailPayload);
    await getEmailTransport().send(rendered);
    return { sent: true };
  }

  // Reminder-specific guards
  if (booking.status !== BookingStatus.confirmed) {
    return { sent: false, reason: 'NOT_CONFIRMED' };
  }

  if (booking.startsAt.toISOString() !== data.expectedStartsAt) {
    return { sent: false, reason: 'TIME_CHANGED' };
  }

  if (booking.startsAt.getTime() <= now.getTime()) {
    return { sent: false, reason: 'ALREADY_STARTED' };
  }

  if (booking.reminderSentAt !== null) {
    return { sent: false, reason: 'ALREADY_SENT' };
  }

  // Atomically claim reminderSentAt before sending so concurrent workers or retries never duplicate
  const claimedAt = new Date(now.getTime());
  const claim = await prisma.booking.updateMany({
    where: {
      id: booking.id,
      status: BookingStatus.confirmed,
      startsAt: booking.startsAt,
      reminderSentAt: null,
    },
    data: {
      reminderSentAt: claimedAt,
    },
  });

  if (claim.count === 0) {
    return { sent: false, reason: 'ALREADY_CLAIMED_OR_CHANGED' };
  }

  try {
    const rendered = renderBookingEmail('booking-reminder', emailPayload);
    await getEmailTransport().send(rendered);
    return { sent: true };
  } catch (err) {
    // Release claim on transient transport failure so BullMQ retry can send it
    await prisma.booking
      .updateMany({
        where: { id: booking.id, reminderSentAt: claimedAt },
        data: { reminderSentAt: null },
      })
      .catch(() => undefined);
    throw err;
  }
}

/**
 * Retries failed BullMQ email jobs and recovers any due 24-hour reminders that
 * missed queueing (for example, if Redis was temporarily unavailable).
 */
export async function recoverDueReminders(now = new Date()): Promise<{
  retriedFailed: number;
  recoveredDue: number;
}> {
  const queue = getEmailQueue();
  let retriedFailed = 0;
  let recoveredDue = 0;

  const failedJobs = await queue.getFailed(0, 100);
  for (const job of failedJobs) {
    try {
      await job.retry();
      retriedFailed += 1;
    } catch {
      // Ignore if job state changed concurrently
    }
  }

  const windowEnd = new Date(now.getTime() + REMINDER_LEAD_MS);
  const dueBookings = await prisma.booking.findMany({
    where: {
      status: BookingStatus.confirmed,
      reminderSentAt: null,
      startsAt: {
        gt: now,
        lte: windowEnd,
      },
    },
    select: {
      id: true,
      startsAt: true,
      createdAt: true,
    },
    take: 100,
  });

  for (const b of dueBookings) {
    // Do not send 24h reminders for bookings originally created/rescheduled < 24h before start
    if (b.startsAt.getTime() - b.createdAt.getTime() < REMINDER_LEAD_MS) {
      continue;
    }
    if (await isReminderMarkedSkipped(b.id, b.startsAt)) {
      continue;
    }
    const existingJob = await queue.getJob(reminderJobId(b.id));
    if (!existingJob) {
      await queue.add(
        'booking-reminder',
        {
          type: 'booking-reminder',
          bookingId: b.id,
          expectedStartsAt: b.startsAt.toISOString(),
        },
        {
          jobId: reminderJobId(b.id),
        },
      );
      recoveredDue += 1;
    }
  }

  return { retriedFailed, recoveredDue };
}

export interface EmailWorkerHandle {
  worker: Worker<EmailJobData>;
  close: () => Promise<void>;
}

export function startEmailWorker(options: { runRecoveryInterval?: boolean } = {}): EmailWorkerHandle {
  const workerRedis: Redis = createBullMqRedis();

  const worker = new Worker<EmailJobData>(
    EMAIL_QUEUE_NAME,
    async (job: Job<EmailJobData>) => {
      await processEmailJob(job.data);
    },
    {
      connection: workerRedis,
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    if (env.NODE_ENV !== 'test') {
      console.error(`[EMAIL WORKER] Job ${job?.id} (${job?.data?.type}) failed:`, err.message);
    }
  });

  let recoveryTimer: NodeJS.Timeout | null = null;
  if (options.runRecoveryInterval !== false) {
    recoveryTimer = setInterval(() => {
      void recoverDueReminders().catch((err) => {
        if (env.NODE_ENV !== 'test') {
          console.error('[EMAIL WORKER] Recovery sweep failed:', err);
        }
      });
    }, 60_000);
    recoveryTimer.unref();
  }

  return {
    worker,
    close: async () => {
      if (recoveryTimer) {
        clearInterval(recoveryTimer);
        recoveryTimer = null;
      }
      await worker.close();
      await workerRedis.quit().catch(() => undefined);
    },
  };
}
