import { Router } from 'express';
import { Role } from '@prisma/client';
import {
  setAvailabilitySchema,
  validateAvailabilityIntervals,
} from '../lib/availability-validation.js';
import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

export function createAvailabilityRouter(): Router {
  const router = Router();

  router.use(requireAuth, requireRole(Role.OWNER));

  // Replace weekly availability for the authenticated owner's business.
  // Existing bookings are never modified or deleted when working hours change.
  router.put('/', async (req, res, next) => {
    try {
      const { intervals } = setAvailabilitySchema.parse(req.body);
      const normalized = validateAvailabilityIntervals(intervals);

      const business = await prisma.business.findUnique({
        where: { ownerId: req.user!.id },
        select: { id: true },
      });

      if (!business) {
        throw new AppError(
          404,
          'BUSINESS_NOT_FOUND',
          'Create your business profile before setting availability',
        );
      }

      const availability = await prisma.$transaction(async (tx) => {
        await tx.availability.deleteMany({
          where: { businessId: business.id },
        });

        if (normalized.length > 0) {
          await tx.availability.createMany({
            data: normalized.map((item) => ({
              businessId: business.id,
              weekday: item.weekday,
              startTime: item.startTime,
              endTime: item.endTime,
            })),
          });
        }

        return tx.availability.findMany({
          where: { businessId: business.id },
          orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
          select: {
            id: true,
            weekday: true,
            startTime: true,
            endTime: true,
          },
        });
      });

      res.status(200).json({ availability });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
