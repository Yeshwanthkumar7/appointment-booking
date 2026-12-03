import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';

export const EMAIL_QUEUE_NAME = 'emails';
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;
const SKIP_KEY_PREFIX = 'reminder:skip:';

export type EmailJobData =
  | { type: 'booking-confirmation'; bookingId: string }
  | { type: 'booking-rescheduled'; bookingId: string }
  | { type: 'booking-cancellation'; bookingId: string }
  | { type: 'booking-reminder'; bookingId: string; expectedStartsAt: string };

export function reminderJobId(bookingId: string): string {
  return `reminder-${bookingId}`;
}

export function createBullMqRedis(): Redis {
  return new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: false,
  });
}

let queueInstance: Queue<EmailJobData> | null = null;
let queueRedis: Redis | null = null;

export function getEmailQueue(): Queue<EmailJobData> {
  if (!queueInstance) {
    queueRedis = createBullMqRedis();
    queueRedis.on('error', (err) => {
      if (env.NODE_ENV !== 'test') {
        console.error('[EMAIL QUEUE] Redis error:', err.message);
      }
    });
    queueInstance = new Queue<EmailJobData>(EMAIL_QUEUE_NAME, {
      connection: queueRedis,
      defaultJobOptions: {
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: 100,
        removeOnFail: false,
      },
    });
  }
  return queueInstance;
}

export async function closeEmailQueue(): Promise<void> {
  if (queueInstance) {
    await queueInstance.close().catch(() => undefined);
    queueInstance = null;
  }
  if (queueRedis) {
    await queueRedis.quit().catch(() => undefined);
    queueRedis = null;
  }
}

export async function cancelScheduledReminder(bookingId: string): Promise<void> {
  const queue = getEmailQueue();
  const job = await queue.getJob(reminderJobId(bookingId));
  if (job) {
    await job.remove().catch(() => undefined);
  }
}

export async function markReminderSkipped(bookingId: string, startsAt: Date): Promise<void> {
  const ttlSeconds = Math.max(60, Math.ceil((startsAt.getTime() - Date.now()) / 1000) + 3600);
  const client = queueRedis ?? createBullMqRedis();
  const createdTemp = !queueRedis;
  try {
    await client.set(`${SKIP_KEY_PREFIX}${bookingId}`, startsAt.toISOString(), 'EX', ttlSeconds);
  } finally {
    if (createdTemp) {
      await client.quit().catch(() => undefined);
    }
  }
}

export async function isReminderMarkedSkipped(bookingId: string, startsAt: Date): Promise<boolean> {
  const client = queueRedis ?? createBullMqRedis();
  const createdTemp = !queueRedis;
  try {
    const val = await client.get(`${SKIP_KEY_PREFIX}${bookingId}`);
    return val === startsAt.toISOString();
  } catch {
    return false;
  } finally {
    if (createdTemp) {
      await client.quit().catch(() => undefined);
    }
  }
}

export async function clearReminderSkipped(bookingId: string): Promise<void> {
  const client = queueRedis ?? createBullMqRedis();
  const createdTemp = !queueRedis;
  try {
    await client.del(`${SKIP_KEY_PREFIX}${bookingId}`);
  } catch {
    // Non-fatal
  } finally {
    if (createdTemp) {
      await client.quit().catch(() => undefined);
    }
  }
}

export async function scheduleBookingReminder(
  bookingId: string,
  startsAt: Date,
  now = new Date(),
): Promise<{ scheduled: boolean }> {
  const delayMs = startsAt.getTime() - REMINDER_LEAD_MS - now.getTime();
  await cancelScheduledReminder(bookingId);

  if (delayMs <= 0) {
    await markReminderSkipped(bookingId, startsAt).catch(() => undefined);
    return { scheduled: false };
  }

  await clearReminderSkipped(bookingId);
  const queue = getEmailQueue();
  const id = reminderJobId(bookingId);

  // If the prior job with deterministic id was mid-flight/active and couldn't be removed,
  // fall back to a timestamped jobId so the new reminder is still queued.
  const existing = await queue.getJob(id);
  const effectiveJobId = existing ? `${id}-${startsAt.getTime()}` : id;

  await queue.add(
    'booking-reminder',
    {
      type: 'booking-reminder',
      bookingId,
      expectedStartsAt: startsAt.toISOString(),
    },
    {
      jobId: effectiveJobId,
      delay: delayMs,
    },
  );

  return { scheduled: true };
}

const ENQUEUE_TIMEOUT_MS = 1500;

async function withTimeout<T>(promise: Promise<T>, ms = ENQUEUE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Email queue timeout after ${ms}ms`)), ms);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function enqueueBookingConfirmation(
  bookingId: string,
  startsAt: Date,
): Promise<{ queued: boolean }> {
  try {
    await withTimeout(
      (async () => {
        const queue = getEmailQueue();
        await queue.add('booking-confirmation', {
          type: 'booking-confirmation',
          bookingId,
        });
        await scheduleBookingReminder(bookingId, startsAt);
      })(),
    );
    return { queued: true };
  } catch (err) {
    console.error('[EMAIL QUEUE] Failed to enqueue confirmation/reminder:', err);
    return { queued: false };
  }
}

export async function enqueueBookingRescheduled(
  bookingId: string,
  newStartsAt: Date,
): Promise<{ queued: boolean }> {
  try {
    await withTimeout(
      (async () => {
        await cancelScheduledReminder(bookingId);
        const queue = getEmailQueue();
        await queue.add('booking-rescheduled', {
          type: 'booking-rescheduled',
          bookingId,
        });
        await scheduleBookingReminder(bookingId, newStartsAt);
      })(),
    );
    return { queued: true };
  } catch (err) {
    console.error('[EMAIL QUEUE] Failed to enqueue reschedule email/reminder:', err);
    return { queued: false };
  }
}

export async function enqueueBookingCancellation(bookingId: string): Promise<{ queued: boolean }> {
  try {
    await withTimeout(
      (async () => {
        await cancelScheduledReminder(bookingId);
        const queue = getEmailQueue();
        await queue.add('booking-cancellation', {
          type: 'booking-cancellation',
          bookingId,
        });
      })(),
    );
    return { queued: true };
  } catch (err) {
    console.error('[EMAIL QUEUE] Failed to enqueue cancellation email:', err);
    return { queued: false };
  }
}
