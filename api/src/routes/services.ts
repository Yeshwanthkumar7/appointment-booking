import { Router } from 'express';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const uuidSchema = z.string().uuid('Invalid service id');

const createServiceSchema = z.object({
  name: z.string().trim().min(2, 'Service name must be at least 2 characters').max(120),
  durationMin: z
    .number()
    .int('Duration must be a whole number of minutes')
    .min(5, 'Duration must be at least 5 minutes')
    .max(480, 'Duration cannot exceed 480 minutes'),
  price: z.number().int('Price must be a whole number').min(0, 'Price cannot be negative').max(1_000_000),
  active: z.boolean().optional().default(true),
});

const updateServiceSchema = z
  .object({
    name: z.string().trim().min(2, 'Service name must be at least 2 characters').max(120).optional(),
    durationMin: z.number().int().min(5).max(480).optional(),
    price: z.number().int().min(0).max(1_000_000).optional(),
    active: z.boolean().optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided to update',
  });

async function requireOwnerBusiness(ownerId: string) {
  const business = await prisma.business.findUnique({
    where: { ownerId },
    select: { id: true },
  });
  if (!business) {
    throw new AppError(404, 'BUSINESS_NOT_FOUND', 'Create your business profile before managing services');
  }
  return business;
}

export function createServicesRouter(): Router {
  const router = Router();

  router.use(requireAuth, requireRole(Role.OWNER));

  router.post('/', async (req, res, next) => {
    try {
      const data = createServiceSchema.parse(req.body);
      const business = await requireOwnerBusiness(req.user!.id);

      const service = await prisma.service.create({
        data: {
          businessId: business.id,
          name: data.name,
          durationMin: data.durationMin,
          price: data.price,
          active: data.active,
        },
      });

      res.status(201).json({ service });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', async (req, res, next) => {
    try {
      const id = uuidSchema.parse(req.params.id);
      const data = updateServiceSchema.parse(req.body);
      const ownerBusiness = await requireOwnerBusiness(req.user!.id);

      const existing = await prisma.service.findUnique({
        where: { id },
      });
      if (!existing) {
        throw new AppError(404, 'SERVICE_NOT_FOUND', 'Service not found');
      }
      if (existing.businessId !== ownerBusiness.id) {
        throw new AppError(403, 'FORBIDDEN', 'You cannot modify another business\'s service');
      }

      const service = await prisma.service.update({
        where: { id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.durationMin !== undefined ? { durationMin: data.durationMin } : {}),
          ...(data.price !== undefined ? { price: data.price } : {}),
          ...(data.active !== undefined ? { active: data.active } : {}),
        },
      });

      res.status(200).json({ service });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      const id = uuidSchema.parse(req.params.id);
      const ownerBusiness = await requireOwnerBusiness(req.user!.id);

      const existing = await prisma.service.findUnique({
        where: { id },
      });
      if (!existing) {
        throw new AppError(404, 'SERVICE_NOT_FOUND', 'Service not found');
      }
      if (existing.businessId !== ownerBusiness.id) {
        throw new AppError(403, 'FORBIDDEN', 'You cannot deactivate another business\'s service');
      }

      const service = await prisma.service.update({
        where: { id },
        data: { active: false },
      });

      res.status(200).json({ service });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
