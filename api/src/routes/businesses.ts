import { Router } from 'express';
import { Prisma, Role } from '@prisma/client';
import { IANAZone } from 'luxon';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { computeOpenSlots, getLocalDayUtcBounds } from '../lib/slots.js';
import { attachOptionalAuth, requireAuth, requireRole } from '../middleware/auth.js';

const RESERVED_SLUGS = new Set(['me', 'new', 'edit', 'admin']);

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, 'Slug must be at least 2 characters')
  .max(80, 'Slug must be at most 80 characters')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug may only contain lowercase letters, numbers, and hyphens')
  .refine((slug) => !RESERVED_SLUGS.has(slug), 'This slug is reserved');

const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((tz) => IANAZone.isValidZone(tz), 'Invalid IANA timezone');

const createBusinessSchema = z.object({
  name: z.string().trim().min(2, 'Business name must be at least 2 characters').max(120),
  slug: slugSchema,
  timezone: timezoneSchema.default('Asia/Kolkata'),
  category: z.string().trim().min(2).max(50).optional(),
  description: z.string().trim().max(500).optional(),
});

const updateBusinessSchema = z
  .object({
    name: z.string().trim().min(2, 'Business name must be at least 2 characters').max(120).optional(),
    slug: slugSchema.optional(),
    timezone: timezoneSchema.optional(),
    category: z.string().trim().min(2).max(50).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided to update',
  });

export function createBusinessesRouter(): Router {
  const router = Router();

  // Public: list businesses with optional search & category filter
  const listBusinessesQuerySchema = z.object({
    q: z.string().trim().max(100).optional(),
    category: z.string().trim().max(50).optional(),
  });

  router.get('/', async (req, res, next) => {
    try {
      const parsedQuery = listBusinessesQuerySchema.parse(req.query);
      const q = parsedQuery.q ?? '';
      const category = parsedQuery.category ?? '';

      const businesses = await prisma.business.findMany({
        where: {
          ...(q
            ? {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { description: { contains: q, mode: 'insensitive' } },
                  { category: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
          ...(category ? { category: { equals: category, mode: 'insensitive' } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          name: true,
          slug: true,
          timezone: true,
          category: true,
          description: true,
          createdAt: true,
          services: {
            where: { active: true },
            orderBy: { price: 'asc' },
            select: {
              id: true,
              name: true,
              durationMin: true,
              price: true,
            },
          },
        },
      });

      res.status(200).json({ businesses });
    } catch (err) {
      next(err);
    }
  });

  // Owner-only: view own business (including inactive services and availability)
  router.get('/me', requireAuth, requireRole(Role.OWNER), async (req, res, next) => {
    try {
      const business = await prisma.business.findUnique({
        where: { ownerId: req.user!.id },
        include: {
          services: { orderBy: [{ active: 'desc' }, { name: 'asc' }] },
          availability: { orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }] },
        },
      });

      if (!business) {
        throw new AppError(404, 'BUSINESS_NOT_FOUND', 'You have not created a business yet');
      }

      res.status(200).json({ business });
    } catch (err) {
      next(err);
    }
  });

  // Owner-only: create business (one business per owner)
  router.post('/', requireAuth, requireRole(Role.OWNER), async (req, res, next) => {
    try {
      const data = createBusinessSchema.parse(req.body);

      const existingOwnerBusiness = await prisma.business.findUnique({
        where: { ownerId: req.user!.id },
        select: { id: true },
      });
      if (existingOwnerBusiness) {
        throw new AppError(
          409,
          'BUSINESS_ALREADY_EXISTS',
          'Each owner can manage only one business',
        );
      }

      const existingSlug = await prisma.business.findUnique({
        where: { slug: data.slug },
        select: { id: true },
      });
      if (existingSlug) {
        throw new AppError(409, 'SLUG_TAKEN', 'This business URL slug is already taken');
      }

      const business = await prisma.business
        .create({
          data: {
            ownerId: req.user!.id,
            name: data.name,
            slug: data.slug,
            timezone: data.timezone,
            category: data.category ?? null,
            description: data.description ?? null,
          },
        })
        .catch((err: unknown) => {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            throw new AppError(409, 'SLUG_TAKEN', 'Business slug or owner already exists');
          }
          throw err;
        });

      res.status(201).json({ business });
    } catch (err) {
      next(err);
    }
  });

  // Owner-only: update own business
  router.patch('/me', requireAuth, requireRole(Role.OWNER), async (req, res, next) => {
    try {
      const data = updateBusinessSchema.parse(req.body);

      const existing = await prisma.business.findUnique({
        where: { ownerId: req.user!.id },
        select: { id: true },
      });
      if (!existing) {
        throw new AppError(404, 'BUSINESS_NOT_FOUND', 'You have not created a business yet');
      }

      if (data.slug) {
        const slugOwner = await prisma.business.findUnique({
          where: { slug: data.slug },
          select: { id: true },
        });
        if (slugOwner && slugOwner.id !== existing.id) {
          throw new AppError(409, 'SLUG_TAKEN', 'This business URL slug is already taken');
        }
      }

      const business = await prisma.business.update({
        where: { id: existing.id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.slug !== undefined ? { slug: data.slug } : {}),
          ...(data.timezone !== undefined ? { timezone: data.timezone } : {}),
          ...(data.category !== undefined ? { category: data.category } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
        },
      });

      res.status(200).json({ business });
    } catch (err) {
      next(err);
    }
  });

  // Public: view business by slug (active services + weekly availability)
  router.get('/:slug', async (req, res, next) => {
    try {
      const slug = String(req.params.slug).trim().toLowerCase();
      const business = await prisma.business.findUnique({
        where: { slug },
        select: {
          id: true,
          name: true,
          slug: true,
          timezone: true,
          category: true,
          description: true,
          createdAt: true,
          services: {
            where: { active: true },
            orderBy: { name: 'asc' },
            select: {
              id: true,
              businessId: true,
              name: true,
              durationMin: true,
              price: true,
              active: true,
            },
          },
          availability: {
            orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
            select: {
              id: true,
              weekday: true,
              startTime: true,
              endTime: true,
            },
          },
        },
      });

      if (!business) {
        throw new AppError(404, 'BUSINESS_NOT_FOUND', 'Business not found');
      }

      res.status(200).json({ business });
    } catch (err) {
      next(err);
    }
  });

  // Public: view weekly availability for a business
  router.get('/:slug/availability', async (req, res, next) => {
    try {
      const slug = String(req.params.slug).trim().toLowerCase();
      const business = await prisma.business.findUnique({
        where: { slug },
        select: {
          id: true,
          timezone: true,
          availability: {
            orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
            select: {
              id: true,
              weekday: true,
              startTime: true,
              endTime: true,
            },
          },
        },
      });

      if (!business) {
        throw new AppError(404, 'BUSINESS_NOT_FOUND', 'Business not found');
      }

      res.status(200).json({
        businessId: business.id,
        timezone: business.timezone,
        availability: business.availability,
      });
    } catch (err) {
      next(err);
    }
  });

  // Public: get open 15-minute slots for a service and local date (YYYY-MM-DD)
  const slotsQuerySchema = z.object({
    serviceId: z.uuid('serviceId must be a valid UUID'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be in YYYY-MM-DD format'),
    excludeBookingId: z.uuid('excludeBookingId must be a valid UUID').optional(),
  });

  router.get('/:slug/slots', attachOptionalAuth, async (req, res, next) => {
    try {
      const slug = String(req.params.slug).trim().toLowerCase();
      const query = slotsQuerySchema.parse(req.query);

      const business = await prisma.business.findUnique({
        where: { slug },
        select: {
          id: true,
          ownerId: true,
          timezone: true,
          availability: {
            select: {
              weekday: true,
              startTime: true,
              endTime: true,
            },
          },
        },
      });

      if (!business) {
        throw new AppError(404, 'BUSINESS_NOT_FOUND', 'Business not found');
      }

      const service = await prisma.service.findFirst({
        where: {
          id: query.serviceId,
          businessId: business.id,
        },
        select: {
          id: true,
          durationMin: true,
          active: true,
        },
      });

      if (!service) {
        throw new AppError(404, 'SERVICE_NOT_FOUND', 'Service not found for this business');
      }
      if (!service.active) {
        throw new AppError(400, 'SERVICE_INACTIVE', 'This service is inactive and cannot be booked');
      }

      // Only exclude a booking if the authenticated user owns that booking (or owns the business)
      let authorizedExcludeId: string | undefined;
      if (query.excludeBookingId && req.user) {
        const bookingToExclude = await prisma.booking.findUnique({
          where: { id: query.excludeBookingId },
          select: { id: true, customerId: true, businessId: true },
        });
        if (
          bookingToExclude &&
          bookingToExclude.businessId === business.id &&
          (bookingToExclude.customerId === req.user.id || business.ownerId === req.user.id)
        ) {
          authorizedExcludeId = bookingToExclude.id;
        }
      }

      const { dayStartUtc, dayEndUtc } = getLocalDayUtcBounds(query.date, business.timezone);

      const confirmedBookings = await prisma.booking.findMany({
        where: {
          businessId: business.id,
          status: 'confirmed',
          startsAt: { lt: dayEndUtc },
          endsAt: { gt: dayStartUtc },
        },
        select: {
          id: true,
          startsAt: true,
          endsAt: true,
        },
      });

      const slots = computeOpenSlots({
        date: query.date,
        timezone: business.timezone,
        durationMin: service.durationMin,
        availability: business.availability,
        confirmedBookings,
        excludeBookingId: authorizedExcludeId,
      });

      res.status(200).json({
        businessId: business.id,
        serviceId: service.id,
        date: query.date,
        timezone: business.timezone,
        slots,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
