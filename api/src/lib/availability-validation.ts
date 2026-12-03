import { z } from 'zod';
import { AppError } from './errors.js';

const START_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const END_TIME_RE = /^(?:([01]\d|2[0-3]):([0-5]\d)|24:00)$/;

export const availabilityIntervalSchema = z.object({
  weekday: z.number().int().min(0, 'Weekday must be between 0 and 6').max(6, 'Weekday must be between 0 and 6'),
  startTime: z.string().regex(START_TIME_RE, 'startTime must be in HH:mm format (00:00–23:59)'),
  endTime: z.string().regex(END_TIME_RE, 'endTime must be in HH:mm format (00:00–24:00)'),
});

export const setAvailabilitySchema = z.object({
  intervals: z.array(availabilityIntervalSchema).max(50, 'Too many availability intervals'),
});

export type AvailabilityIntervalInput = z.infer<typeof availabilityIntervalSchema>;

export function parseTimeToMinutes(time: string): number {
  const [hoursStr, minutesStr] = time.split(':');
  return Number(hoursStr) * 60 + Number(minutesStr);
}

/**
 * Validates that every interval has startTime < endTime and that no two intervals
 * on the same weekday overlap (adjacent intervals such as 09:00-12:00 and 12:00-17:00 are allowed).
 */
export function validateAvailabilityIntervals(
  intervals: AvailabilityIntervalInput[],
): AvailabilityIntervalInput[] {
  const byWeekday = new Map<number, Array<{ start: number; end: number; item: AvailabilityIntervalInput }>>();

  for (const item of intervals) {
    const start = parseTimeToMinutes(item.startTime);
    const end = parseTimeToMinutes(item.endTime);

    if (start >= end) {
      throw new AppError(
        400,
        'INVALID_AVAILABILITY',
        `startTime (${item.startTime}) must be earlier than endTime (${item.endTime})`,
      );
    }

    const list = byWeekday.get(item.weekday) ?? [];
    list.push({ start, end, item });
    byWeekday.set(item.weekday, list);
  }

  const normalized: AvailabilityIntervalInput[] = [];

  for (const [weekday, list] of [...byWeekday.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.start - b.start || a.end - b.end);

    for (let i = 1; i < list.length; i += 1) {
      const prev = list[i - 1];
      const curr = list[i];
      if (prev.end > curr.start) {
        throw new AppError(
          400,
          'OVERLAPPING_AVAILABILITY',
          `Overlapping working hours on weekday ${weekday}: ${prev.item.startTime}-${prev.item.endTime} overlaps with ${curr.item.startTime}-${curr.item.endTime}`,
        );
      }
    }

    for (const entry of list) {
      normalized.push(entry.item);
    }
  }

  return normalized;
}
