import { Router } from 'express';
import { BookingStatus, Prisma, Role } from '@prisma/client';
import { z } from 'zod';
import {
  enqueueBookingCancellation,
  enqueueBookingConfirmation,
  enqueueBookingRescheduled,
} from '../lib/email-queue.js';
import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { getLocalDayUtcBounds, validateSlotWithinSchedule } from '../lib/slots.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

const uuidSchema = z.uuid('Invalid booking id');

const createBookingSchema = z.object({
  serviceId: z.uuid('serviceId must be a valid UUID'),
  businessId: z.uuid('businessId must be a valid UUID').optional(),
  startsAt: z.iso.datetime({ offset: true, message: 'startsAt must be an ISO-8601 timestamp with timezone' }),
});

const rescheduleBookingSchema = z.object({
  startsAt: z.iso.datetime({ offset: true, message: 'startsAt must be an ISO-8601 timestamp with timezone' }),
});

const listBookingsQuerySchema = z.object({
  status: z.enum([BookingStatus.confirmed, BookingStatus.cancelled, BookingStatus.completed]).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

const bookingInclude = {
  service: {
    select: {
      id: true,
      name: true,
      durationMin: true,
      price: true,
      active: true,
    },
  },
  business: {
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      category: true,
    },
  },
  customer: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
} as const;

function isExclusionViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2004') {
    return true;
  }
  if (err instanceof Error) {
    return (
      err.message.includes('23P01') ||
      err.message.includes('bookings_no_overlapping_confirmed') ||
      err.message.includes('exclusion constraint')
    );
  }
  return false;
}

/**
 * Acquires a transaction-scoped advisory lock per business so parallel overlapping
 * inserts/reschedules serialize cleanly without PostgreSQL GiST index deadlocks (40P01).
 */
async function lockBusinessForScheduling(
  tx: Prisma.TransactionClient,
  businessId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${businessId}))`;
}

/**
 * Acquires a row-level PostgreSQL lock on the booking inside a transaction so
 * concurrent cancel, reschedule, and complete requests serialize cleanly.
 */
async function lockBookingRow(tx: Prisma.TransactionClient, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "bookings" WHERE id = ${id}::uuid FOR UPDATE`;
}

export function createBookingsRouter(): Router {
  const router = Router();

  router.use(requireAuth);

  // List bookings for the authenticated customer or business owner
  router.get('/', async (req, res, next) => {
    try {
      const query = listBookingsQuerySchema.parse(req.query);

      let businessScope: { id: string; timezone: string } | null = null;
      if (req.user!.role === Role.OWNER) {
        businessScope = await prisma.business.findUnique({
          where: { ownerId: req.user!.id },
          select: { id: true, timezone: true },
        });
        if (!businessScope) {
          res.status(200).json({ bookings: [] });
          return;
        }
      }

      const where: Prisma.BookingWhereInput =
        req.user!.role === Role.OWNER
          ? { businessId: businessScope!.id }
          : { customerId: req.user!.id };

      if (query.status) {
        where.status = query.status;
      }

      if (query.date) {
        const tz = businessScope?.timezone ?? 'Asia/Kolkata';
        const { dayStartUtc, dayEndUtc } = getLocalDayUtcBounds(query.date, tz);
        where.startsAt = { lt: dayEndUtc };
        where.endsAt = { gt: dayStartUtc };
      } else if (query.from || query.to) {
        if (query.to) {
          where.startsAt = { lt: new Date(query.to) };
        }
        if (query.from) {
          where.endsAt = { gt: new Date(query.from) };
        }
      }

      const bookings = await prisma.booking.findMany({
        where,
        orderBy: { startsAt: 'asc' },
        take: 500,
        include: bookingInclude,
      });

      res.status(200).json({ bookings });
    } catch (err) {
      next(err);
    }
  });

  // View a single booking (only its customer or business owner)
  router.get('/:id', async (req, res, next) => {
    try {
      const id = uuidSchema.parse(req.params.id);

      const booking = await prisma.booking.findUnique({
        where: { id },
        include: {
          ...bookingInclude,
          business: {
            select: {
              id: true,
              ownerId: true,
              name: true,
              slug: true,
              timezone: true,
              category: true,
            },
          },
        },
      });

      if (!booking) {
        throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
      }

      const isCustomerOwner = req.user!.role === Role.CUSTOMER && booking.customerId === req.user!.id;
      const isBusinessOwner = req.user!.role === Role.OWNER && booking.business.ownerId === req.user!.id;

      if (!isCustomerOwner && !isBusinessOwner) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have access to this booking');
      }

      const { ownerId: _ownerId, ...publicBusiness } = booking.business;
      res.status(200).json({
        booking: {
          ...booking,
          business: publicBusiness,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Create a booking (customers only)
  router.post('/', requireRole(Role.CUSTOMER), async (req, res, next) => {
    try {
      const data = createBookingSchema.parse(req.body);
      const now = new Date();

      const service = await prisma.service.findUnique({
        where: { id: data.serviceId },
        include: {
          business: {
            include: {
              availability: {
                select: {
                  weekday: true,
                  startTime: true,
                  endTime: true,
                },
              },
            },
          },
        },
      });

      if (!service) {
        throw new AppError(404, 'SERVICE_NOT_FOUND', 'Service not found');
      }

      if (data.businessId && data.businessId !== service.businessId) {
        throw new AppError(400, 'SERVICE_BUSINESS_MISMATCH', 'Service does not belong to the specified business');
      }

      if (!service.active) {
        throw new AppError(400, 'SERVICE_INACTIVE', 'Inactive services cannot be booked');
      }

      const { startsAt, endsAt } = validateSlotWithinSchedule({
        startsAtIso: data.startsAt,
        timezone: service.business.timezone,
        durationMin: service.durationMin,
        availability: service.business.availability,
        now,
      });

      const booking = await prisma
        .$transaction(async (tx) => {
          await lockBusinessForScheduling(tx, service.businessId);

          const conflicting = await tx.booking.findFirst({
            where: {
              businessId: service.businessId,
              status: BookingStatus.confirmed,
              startsAt: { lt: endsAt },
              endsAt: { gt: startsAt },
            },
            select: { id: true },
          });

          if (conflicting) {
            throw new AppError(409, 'SLOT_TAKEN', 'This time slot is already booked');
          }

          return tx.booking.create({
            data: {
              businessId: service.businessId,
              serviceId: service.id,
              customerId: req.user!.id,
              startsAt,
              endsAt,
              status: BookingStatus.confirmed,
            },
            include: bookingInclude,
          });
        })
        .catch((err: unknown) => {
          if (isExclusionViolation(err)) {
            throw new AppError(409, 'SLOT_TAKEN', 'This time slot is already booked');
          }
          throw err;
        });

      await enqueueBookingConfirmation(booking.id, booking.startsAt);

      res.status(201).json({ booking });
    } catch (err) {
      next(err);
    }
  });

  // Reschedule a booking (customer only, >= 2 hours before start, active service, row-locked)
  router.patch('/:id/reschedule', requireRole(Role.CUSTOMER), async (req, res, next) => {
    try {
      const id = uuidSchema.parse(req.params.id);
      const data = rescheduleBookingSchema.parse(req.body);
      const now = new Date();

      const bookingMeta = await prisma.booking.findUnique({
        where: { id },
        select: { businessId: true },
      });

      const booking = await prisma
        .$transaction(async (tx) => {
          if (bookingMeta) {
            await lockBusinessForScheduling(tx, bookingMeta.businessId);
          }
          await lockBookingRow(tx, id);

          const existing = await tx.booking.findUnique({
            where: { id },
            include: {
              service: true,
              business: {
                include: {
                  availability: {
                    select: {
                      weekday: true,
                      startTime: true,
                      endTime: true,
                    },
                  },
                },
              },
            },
          });

          if (!existing) {
            throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
          }

          if (existing.customerId !== req.user!.id) {
            throw new AppError(403, 'FORBIDDEN', 'You can only reschedule your own bookings');
          }

          if (existing.status !== BookingStatus.confirmed) {
            throw new AppError(
              409,
              'BOOKING_NOT_CONFIRMED',
              'Only confirmed bookings can be rescheduled',
            );
          }

          if (!existing.service.active) {
            throw new AppError(400, 'SERVICE_INACTIVE', 'Inactive services cannot be rescheduled');
          }

          if (existing.startsAt.getTime() - now.getTime() < TWO_HOURS_MS) {
            throw new AppError(
              400,
              'RESCHEDULE_CUTOFF',
              'Customers can only reschedule at least 2 hours before the appointment starts',
            );
          }

          const { startsAt, endsAt } = validateSlotWithinSchedule({
            startsAtIso: data.startsAt,
            timezone: existing.business.timezone,
            durationMin: existing.service.durationMin,
            availability: existing.business.availability,
            now,
          });

          const conflicting = await tx.booking.findFirst({
            where: {
              id: { not: existing.id },
              businessId: existing.businessId,
              status: BookingStatus.confirmed,
              startsAt: { lt: endsAt },
              endsAt: { gt: startsAt },
            },
            select: { id: true },
          });

          if (conflicting) {
            throw new AppError(409, 'SLOT_TAKEN', 'This time slot is already booked');
          }

          return tx.booking.update({
            where: { id: existing.id },
            data: {
              startsAt,
              endsAt,
              reminderSentAt: null,
            },
            include: bookingInclude,
          });
        })
        .catch((err: unknown) => {
          if (isExclusionViolation(err)) {
            throw new AppError(409, 'SLOT_TAKEN', 'This time slot is already booked');
          }
          throw err;
        });

      await enqueueBookingRescheduled(booking.id, booking.startsAt);

      res.status(200).json({ booking });
    } catch (err) {
      next(err);
    }
  });

  // Cancel a booking (customer >= 2 hours before start, or business owner, row-locked)
  router.patch('/:id/cancel', async (req, res, next) => {
    try {
      const id = uuidSchema.parse(req.params.id);
      const now = new Date();

      const booking = await prisma.$transaction(async (tx) => {
        await lockBookingRow(tx, id);

        const existing = await tx.booking.findUnique({
          where: { id },
          include: {
            business: {
              select: {
                id: true,
                ownerId: true,
              },
            },
          },
        });

        if (!existing) {
          throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
        }

        const isCustomerOwner =
          req.user!.role === Role.CUSTOMER && existing.customerId === req.user!.id;
        const isBusinessOwner =
          req.user!.role === Role.OWNER && existing.business.ownerId === req.user!.id;

        if (!isCustomerOwner && !isBusinessOwner) {
          throw new AppError(403, 'FORBIDDEN', 'You do not have permission to cancel this booking');
        }

        if (existing.status !== BookingStatus.confirmed) {
          throw new AppError(
            409,
            'BOOKING_NOT_CONFIRMED',
            'Only confirmed bookings can be cancelled',
          );
        }

        if (isCustomerOwner && existing.startsAt.getTime() - now.getTime() < TWO_HOURS_MS) {
          throw new AppError(
            400,
            'CANCEL_CUTOFF',
            'Customers can only cancel at least 2 hours before the appointment starts',
          );
        }

        return tx.booking.update({
          where: { id: existing.id },
          data: { status: BookingStatus.cancelled },
          include: bookingInclude,
        });
      });

      await enqueueBookingCancellation(booking.id);

      res.status(200).json({ booking });
    } catch (err) {
      next(err);
    }
  });

  // Mark booking as completed (business owner only, after endsAt, row-locked)
  router.patch('/:id/complete', requireRole(Role.OWNER), async (req, res, next) => {
    try {
      const id = uuidSchema.parse(req.params.id);
      const now = new Date();

      const booking = await prisma.$transaction(async (tx) => {
        await lockBookingRow(tx, id);

        const existing = await tx.booking.findUnique({
          where: { id },
          include: {
            business: {
              select: {
                id: true,
                ownerId: true,
              },
            },
          },
        });

        if (!existing) {
          throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
        }

        if (existing.business.ownerId !== req.user!.id) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'You can only complete bookings for your own business',
          );
        }

        if (existing.status !== BookingStatus.confirmed) {
          throw new AppError(
            409,
            'BOOKING_NOT_CONFIRMED',
            'Only confirmed bookings can be marked completed',
          );
        }

        if (now.getTime() < existing.endsAt.getTime()) {
          throw new AppError(
            400,
            'BOOKING_NOT_ENDED',
            'A booking can only be marked completed after its end time',
          );
        }

        return tx.booking.update({
          where: { id: existing.id },
          data: { status: BookingStatus.completed },
          include: bookingInclude,
        });
      });

      res.status(200).json({ booking });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
