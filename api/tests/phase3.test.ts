import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';

const createdEmails: string[] = [];

async function registerAndGetAgent(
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

describe('Phase 3: Businesses, Services & Weekly Availability', () => {
  const app = createApp();
  let ownerA: Awaited<ReturnType<typeof registerAndGetAgent>>;
  let ownerB: Awaited<ReturnType<typeof registerAndGetAgent>>;
  let customer: Awaited<ReturnType<typeof registerAndGetAgent>>;
  let ownerABusinessId: string;
  let ownerASlug: string;
  let ownerAServiceId: string;

  beforeAll(async () => {
    ownerA = await registerAndGetAgent(app, 'OWNER', 'p3-owner-a');
    ownerB = await registerAndGetAgent(app, 'OWNER', 'p3-owner-b');
    customer = await registerAndGetAgent(app, 'CUSTOMER', 'p3-customer');
  });

  afterAll(async () => {
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({
        where: { email: { in: createdEmails } },
      });
    }
    await prisma.$disconnect();
    if (redis.status !== 'end') {
      await redis.quit().catch(() => undefined);
    }
  });

  it('prevents customers from creating or editing businesses, services, or availability', async () => {
    const createBiz = await customer.agent
      .post('/api/businesses')
      .set('x-csrf-token', customer.csrfToken)
      .send({
        name: 'Customer Illegal Salon',
        slug: `illegal-salon-${Date.now()}`,
      });
    expect(createBiz.status).toBe(403);
    expect(createBiz.body.error.code).toBe('FORBIDDEN');

    const updateBiz = await customer.agent
      .patch('/api/businesses/me')
      .set('x-csrf-token', customer.csrfToken)
      .send({ name: 'Hacked Name' });
    expect(updateBiz.status).toBe(403);

    const createSvc = await customer.agent
      .post('/api/services')
      .set('x-csrf-token', customer.csrfToken)
      .send({ name: 'Cut', durationMin: 30, price: 300 });
    expect(createSvc.status).toBe(403);

    const setAvail = await customer.agent
      .put('/api/availability')
      .set('x-csrf-token', customer.csrfToken)
      .send({ intervals: [{ weekday: 1, startTime: '09:00', endTime: '17:00' }] });
    expect(setAvail.status).toBe(403);
  });

  it('allows an owner to create and update one business, and blocks second business or duplicate slug', async () => {
    ownerASlug = `glow-salon-${Date.now()}`;

    const badTz = await ownerA.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        name: 'Glow Salon',
        slug: ownerASlug,
        timezone: 'Mars/Olympus',
      });
    expect(badTz.status).toBe(400);

    const reservedSlug = await ownerA.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({ name: 'Reserved', slug: 'me' });
    expect(reservedSlug.status).toBe(400);

    const created = await ownerA.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        name: 'Glow Salon',
        slug: ownerASlug,
        timezone: 'Asia/Kolkata',
        category: 'Salon',
        description: 'Hair and skincare studio.',
      });
    expect(created.status).toBe(201);
    expect(created.body.business.timezone).toBe('Asia/Kolkata');
    ownerABusinessId = created.body.business.id;

    // Second business for the same owner is rejected (one business per owner)
    const secondBiz = await ownerA.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        name: 'Second Salon',
        slug: `${ownerASlug}-2`,
      });
    expect(secondBiz.status).toBe(409);
    expect(secondBiz.body.error.code).toBe('BUSINESS_ALREADY_EXISTS');

    // Owner B cannot claim Owner A's slug
    const dupSlug = await ownerB.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerB.csrfToken)
      .send({
        name: 'Tutor Hub',
        slug: ownerASlug,
      });
    expect(dupSlug.status).toBe(409);
    expect(dupSlug.body.error.code).toBe('SLUG_TAKEN');

    // Owner B creates their own business
    const ownerBCreated = await ownerB.agent
      .post('/api/businesses')
      .set('x-csrf-token', ownerB.csrfToken)
      .send({
        name: 'Bright Tutors',
        slug: `bright-tutors-${Date.now()}`,
        category: 'Tutor',
      });
    expect(ownerBCreated.status).toBe(201);

    // Owner A updates their business
    const updated = await ownerA.agent
      .patch('/api/businesses/me')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({ description: 'Updated salon description.' });
    expect(updated.status).toBe(200);
    expect(updated.body.business.description).toBe('Updated salon description.');
  });

  it('prevents one owner from editing or deactivating another owner\'s services', async () => {
    const createSvc = await ownerA.agent
      .post('/api/services')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        name: 'Signature Facial',
        durationMin: 60,
        price: 1500,
      });
    expect(createSvc.status).toBe(201);
    ownerAServiceId = createSvc.body.service.id;

    // Owner B attempts to patch Owner A's service -> 403
    const crossPatch = await ownerB.agent
      .patch(`/api/services/${ownerAServiceId}`)
      .set('x-csrf-token', ownerB.csrfToken)
      .send({ price: 1, name: 'Hijacked Service' });
    expect(crossPatch.status).toBe(403);
    expect(crossPatch.body.error.code).toBe('FORBIDDEN');

    // Owner B attempts to deactivate Owner A's service -> 403
    const crossDelete = await ownerB.agent
      .delete(`/api/services/${ownerAServiceId}`)
      .set('x-csrf-token', ownerB.csrfToken);
    expect(crossDelete.status).toBe(403);
    expect(crossDelete.body.error.code).toBe('FORBIDDEN');

    // Verify Owner A's service is unchanged
    const meRes = await ownerA.agent.get('/api/businesses/me');
    expect(meRes.status).toBe(200);
    const svc = (meRes.body.business.services as Array<{ id: string; price: number; active: boolean }>)
      .find((s) => s.id === ownerAServiceId);
    expect(svc?.price).toBe(1500);
    expect(svc?.active).toBe(true);
  });

  it('deactivates services without deleting them and hides inactive services from public view', async () => {
    const tempSvcRes = await ownerA.agent
      .post('/api/services')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        name: 'Seasonal Spa',
        durationMin: 30,
        price: 700,
      });
    expect(tempSvcRes.status).toBe(201);
    const tempSvcId = tempSvcRes.body.service.id as string;

    const deactivateRes = await ownerA.agent
      .delete(`/api/services/${tempSvcId}`)
      .set('x-csrf-token', ownerA.csrfToken);
    expect(deactivateRes.status).toBe(200);
    expect(deactivateRes.body.service.active).toBe(false);

    // Public view excludes inactive services
    const publicRes = await request(app).get(`/api/businesses/${ownerASlug}`);
    expect(publicRes.status).toBe(200);
    const publicSvcIds = (publicRes.body.business.services as Array<{ id: string }>).map((s) => s.id);
    expect(publicSvcIds).toContain(ownerAServiceId);
    expect(publicSvcIds).not.toContain(tempSvcId);

    // Owner's /me view still shows inactive services
    const meRes = await ownerA.agent.get('/api/businesses/me');
    const meSvcIds = (meRes.body.business.services as Array<{ id: string }>).map((s) => s.id);
    expect(meSvcIds).toContain(tempSvcId);
  });

  it('lists and searches public businesses', async () => {
    const listRes = await request(app).get('/api/businesses?q=Glow&category=Salon');
    expect(listRes.status).toBe(200);
    const slugs = (listRes.body.businesses as Array<{ slug: string }>).map((b) => b.slug);
    expect(slugs).toContain(ownerASlug);
  });

  it('rejects invalid or overlapping working hours and preserves existing bookings when hours change', async () => {
    // 1. startTime >= endTime rejected
    const reversed = await ownerA.agent
      .put('/api/availability')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        intervals: [{ weekday: 1, startTime: '18:00', endTime: '09:00' }],
      });
    expect(reversed.status).toBe(400);
    expect(reversed.body.error.code).toBe('INVALID_AVAILABILITY');

    const equalTimes = await ownerA.agent
      .put('/api/availability')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        intervals: [{ weekday: 1, startTime: '09:00', endTime: '09:00' }],
      });
    expect(equalTimes.status).toBe(400);
    expect(equalTimes.body.error.code).toBe('INVALID_AVAILABILITY');

    // 2. Overlapping intervals on same weekday rejected
    const overlapping = await ownerA.agent
      .put('/api/availability')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        intervals: [
          { weekday: 2, startTime: '09:00', endTime: '13:00' },
          { weekday: 2, startTime: '12:30', endTime: '17:00' },
        ],
      });
    expect(overlapping.status).toBe(400);
    expect(overlapping.body.error.code).toBe('OVERLAPPING_AVAILABILITY');

    // 3. Invalid weekday rejected
    const badWeekday = await ownerA.agent
      .put('/api/availability')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        intervals: [{ weekday: 7, startTime: '09:00', endTime: '17:00' }],
      });
    expect(badWeekday.status).toBe(400);

    // 4. Valid split shift (non-overlapping) accepted
    const valid = await ownerA.agent
      .put('/api/availability')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        intervals: [
          { weekday: 1, startTime: '09:00', endTime: '12:00' },
          { weekday: 1, startTime: '13:00', endTime: '17:00' },
        ],
      });
    expect(valid.status).toBe(200);
    expect(valid.body.availability).toHaveLength(2);

    // 5. Changing hours must NOT delete existing bookings
    const existingBooking = await prisma.booking.create({
      data: {
        businessId: ownerABusinessId,
        serviceId: ownerAServiceId,
        customerId: customer.user.id,
        startsAt: new Date('2027-02-01T04:30:00.000Z'),
        endsAt: new Date('2027-02-01T05:30:00.000Z'),
        status: 'confirmed',
      },
    });

    const updatedHours = await ownerA.agent
      .put('/api/availability')
      .set('x-csrf-token', ownerA.csrfToken)
      .send({
        intervals: [{ weekday: 3, startTime: '10:00', endTime: '14:00' }],
      });
    expect(updatedHours.status).toBe(200);

    const bookingAfter = await prisma.booking.findUnique({
      where: { id: existingBooking.id },
    });
    expect(bookingAfter).not.toBeNull();
    expect(bookingAfter?.status).toBe('confirmed');

    // Clean up booking created directly
    await prisma.booking.delete({ where: { id: existingBooking.id } });
  });
});
