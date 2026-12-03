import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';

const app = createApp();

describe('Phase 1: Health & Database Exclusion Constraint', () => {
  let ownerId: string;
  let customerId: string;
  let businessId: string;
  let serviceId: string;

  beforeAll(async () => {
    const owner = await prisma.user.create({
      data: {
        name: 'Phase1 Test Owner',
        email: `phase1-owner-${Date.now()}@example.com`,
        passwordHash: 'hash-placeholder-for-db-test',
        role: 'OWNER',
      },
    });
    ownerId = owner.id;

    const customer = await prisma.user.create({
      data: {
        name: 'Phase1 Test Customer',
        email: `phase1-customer-${Date.now()}@example.com`,
        passwordHash: 'hash-placeholder-for-db-test',
        role: 'CUSTOMER',
      },
    });
    customerId = customer.id;

    const business = await prisma.business.create({
      data: {
        ownerId,
        name: 'Phase1 Test Studio',
        slug: `phase1-studio-${Date.now()}`,
        timezone: 'Asia/Kolkata',
      },
    });
    businessId = business.id;

    const service = await prisma.service.create({
      data: {
        businessId,
        name: 'Consultation',
        durationMin: 30,
        price: 500,
        active: true,
      },
    });
    serviceId = service.id;
  });

  afterAll(async () => {
    await prisma.booking.deleteMany({ where: { businessId } });
    await prisma.service.deleteMany({ where: { businessId } });
    await prisma.business.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, customerId] } } });
    await prisma.$disconnect();
    if (redis.status !== 'end') {
      await redis.quit().catch(() => undefined);
    }
  });

  it('GET /api/health returns 200 with Postgres and Redis up', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.services).toEqual({ database: 'up', redis: 'up' });
  });

  it('returns consistent JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
      },
    });
  });

  it('enforces btree_gist exclusion constraint for overlapping confirmed bookings', async () => {
    const start1 = new Date('2027-01-15T10:00:00.000Z');
    const end1 = new Date('2027-01-15T10:30:00.000Z');

    await prisma.booking.create({
      data: {
        businessId,
        serviceId,
        customerId,
        startsAt: start1,
        endsAt: end1,
        status: 'confirmed',
      },
    });

    // Overlapping confirmed booking must fail at PostgreSQL level (23P01)
    await expect(
      prisma.booking.create({
        data: {
          businessId,
          serviceId,
          customerId,
          startsAt: new Date('2027-01-15T10:15:00.000Z'),
          endsAt: new Date('2027-01-15T10:45:00.000Z'),
          status: 'confirmed',
        },
      }),
    ).rejects.toThrow(/23P01|bookings_no_overlapping_confirmed|exclusion/i);

    // Adjacent back-to-back confirmed booking [10:30, 11:00) must succeed
    const adjacent = await prisma.booking.create({
      data: {
        businessId,
        serviceId,
        customerId,
        startsAt: new Date('2027-01-15T10:30:00.000Z'),
        endsAt: new Date('2027-01-15T11:00:00.000Z'),
        status: 'confirmed',
      },
    });
    expect(adjacent.status).toBe('confirmed');

    // Overlapping cancelled booking must succeed
    const cancelled = await prisma.booking.create({
      data: {
        businessId,
        serviceId,
        customerId,
        startsAt: start1,
        endsAt: end1,
        status: 'cancelled',
      },
    });
    expect(cancelled.status).toBe('cancelled');
  });
});
