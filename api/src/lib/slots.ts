import { DateTime } from 'luxon';
import { AppError } from './errors.js';
import { parseTimeToMinutes } from './availability-validation.js';

export const SLOT_STEP_MINUTES = 15;

export interface AvailabilityWindow {
  weekday: number;
  startTime: string;
  endTime: string;
}

export interface ConfirmedBookingRange {
  id: string;
  startsAt: Date;
  endsAt: Date;
}

export interface AvailableSlot {
  startsAt: string;
  endsAt: string;
  localDate: string;
  localStart: string;
  localEnd: string;
  timezone: string;
}

function parseHourMinute(time: string): { hour: number; minute: number } {
  const [h, m] = time.split(':').map(Number);
  return { hour: h, minute: m };
}

/**
 * Converts a YYYY-MM-DD date and an availability HH:mm window in the business's
 * IANA timezone into UTC Luxon DateTimes. Uses wall-clock hour/minute assignment
 * so working hours remain exact across DST transitions and supports "24:00".
 */
function availabilityWindowToUtc(
  localDayStart: DateTime,
  startTime: string,
  endTime: string,
): { windowStartUtc: DateTime; windowEndUtc: DateTime } {
  const startHm = parseHourMinute(startTime);
  const windowStartLocal = localDayStart.set({
    hour: startHm.hour,
    minute: startHm.minute,
    second: 0,
    millisecond: 0,
  });

  let windowEndLocal: DateTime;
  if (endTime === '24:00') {
    windowEndLocal = localDayStart.plus({ days: 1 }).startOf('day');
  } else {
    const endHm = parseHourMinute(endTime);
    windowEndLocal = localDayStart.set({
      hour: endHm.hour,
      minute: endHm.minute,
      second: 0,
      millisecond: 0,
    });
  }

  return {
    windowStartUtc: windowStartLocal.toUTC(),
    windowEndUtc: windowEndLocal.toUTC(),
  };
}

/**
 * Computes open 15-minute start slots for a given local date (YYYY-MM-DD) in
 * the business's timezone, ensuring the full service duration fits before closing,
 * excluding past times and overlaps with confirmed bookings.
 */
export function computeOpenSlots(params: {
  date: string;
  timezone: string;
  durationMin: number;
  availability: AvailabilityWindow[];
  confirmedBookings: ConfirmedBookingRange[];
  now?: Date;
  excludeBookingId?: string;
}): AvailableSlot[] {
  const {
    date,
    timezone,
    durationMin,
    availability,
    confirmedBookings,
    now = new Date(),
    excludeBookingId,
  } = params;

  const dayStart = DateTime.fromISO(date, { zone: timezone }).startOf('day');
  if (!dayStart.isValid || dayStart.toISODate() !== date) {
    throw new AppError(400, 'INVALID_DATE', 'Date must be a valid YYYY-MM-DD calendar date');
  }

  // Luxon weekday: 1 (Mon) .. 7 (Sun); DB weekday: 0 (Sun) .. 6 (Sat)
  const dbWeekday = dayStart.weekday % 7;
  const dayWindows = availability
    .filter((w) => w.weekday === dbWeekday)
    .sort((a, b) => parseTimeToMinutes(a.startTime) - parseTimeToMinutes(b.startTime));

  if (dayWindows.length === 0) {
    return [];
  }

  const nowMs = now.getTime();
  const activeBookings = confirmedBookings.filter((b) => b.id !== excludeBookingId);
  const slots: AvailableSlot[] = [];

  for (const window of dayWindows) {
    const { windowStartUtc, windowEndUtc } = availabilityWindowToUtc(
      dayStart,
      window.startTime,
      window.endTime,
    );

    let cursorUtc = windowStartUtc;
    while (cursorUtc.plus({ minutes: durationMin }) <= windowEndUtc) {
      const slotEndUtc = cursorUtc.plus({ minutes: durationMin });
      const slotStartMs = cursorUtc.toMillis();
      const slotEndMs = slotEndUtc.toMillis();

      if (slotStartMs > nowMs) {
        const overlapsExisting = activeBookings.some(
          (b) => slotStartMs < b.endsAt.getTime() && slotEndMs > b.startsAt.getTime(),
        );

        if (!overlapsExisting) {
          const localStart = cursorUtc.setZone(timezone);
          const localEnd = slotEndUtc.setZone(timezone);
          slots.push({
            startsAt: cursorUtc.toISO()!,
            endsAt: slotEndUtc.toISO()!,
            localDate: date,
            localStart: localStart.toFormat('HH:mm'),
            localEnd: localEnd.toFormat('HH:mm'),
            timezone,
          });
        }
      }

      cursorUtc = cursorUtc.plus({ minutes: SLOT_STEP_MINUTES });
    }
  }

  return slots;
}

/**
 * Returns the UTC bounds [dayStartUtc, dayEndUtc) for a YYYY-MM-DD date in timezone.
 */
export function getLocalDayUtcBounds(date: string, timezone: string): {
  dayStartUtc: Date;
  dayEndUtc: Date;
} {
  const dayStart = DateTime.fromISO(date, { zone: timezone }).startOf('day');
  if (!dayStart.isValid || dayStart.toISODate() !== date) {
    throw new AppError(400, 'INVALID_DATE', 'Date must be a valid YYYY-MM-DD calendar date');
  }
  const dayEnd = dayStart.plus({ days: 1 });
  return {
    dayStartUtc: dayStart.toUTC().toJSDate(),
    dayEndUtc: dayEnd.toUTC().toJSDate(),
  };
}

/**
 * Validates that a requested booking/reschedule start timestamp:
 * 1. Is in the future
 * 2. Aligns to the 15-minute grid in the business timezone
 * 3. Fits completely inside one of the business's working-hour windows for that local day
 */
export function validateSlotWithinSchedule(params: {
  startsAtIso: string;
  timezone: string;
  durationMin: number;
  availability: AvailabilityWindow[];
  now?: Date;
}): { startsAt: Date; endsAt: Date } {
  const { startsAtIso, timezone, durationMin, availability, now = new Date() } = params;

  const startsAtUtc = DateTime.fromISO(startsAtIso, { zone: 'utc' });
  if (!startsAtUtc.isValid) {
    throw new AppError(400, 'INVALID_TIMESTAMP', 'startsAt must be a valid ISO-8601 timestamp');
  }

  if (startsAtUtc.toMillis() <= now.getTime()) {
    throw new AppError(400, 'PAST_SLOT', 'Cannot book or reschedule to a time in the past');
  }

  const localStart = startsAtUtc.setZone(timezone);
  if (
    localStart.second !== 0 ||
    localStart.millisecond !== 0 ||
    localStart.minute % SLOT_STEP_MINUTES !== 0
  ) {
    throw new AppError(
      400,
      'INVALID_SLOT_GRID',
      'Appointment start time must align to a 15-minute boundary (e.g. :00, :15, :30, :45)',
    );
  }

  const endsAtUtc = startsAtUtc.plus({ minutes: durationMin });
  const localDayStart = localStart.startOf('day');
  const dbWeekday = localDayStart.weekday % 7;

  const fitsWindow = availability
    .filter((w) => w.weekday === dbWeekday)
    .some((w) => {
      const { windowStartUtc, windowEndUtc } = availabilityWindowToUtc(
        localDayStart,
        w.startTime,
        w.endTime,
      );
      return startsAtUtc >= windowStartUtc && endsAtUtc <= windowEndUtc;
    });

  if (!fitsWindow) {
    throw new AppError(
      400,
      'OUTSIDE_WORKING_HOURS',
      'Selected time does not fit within the business working hours',
    );
  }

  return {
    startsAt: startsAtUtc.toJSDate(),
    endsAt: endsAtUtc.toJSDate(),
  };
}
