import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import argon2 from 'argon2';
import { PrismaClient, Role } from '@prisma/client';
import { DateTime } from 'luxon';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootEnvPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

export function assertSafeSeedEnvironment(nodeEnv = process.env.NODE_ENV): void {
  if (nodeEnv === 'production') {
    throw new Error(
      'Refusing to seed demo accounts with known passwords in production (NODE_ENV=production)',
    );
  }
}

export async function runSeed(prismaClient: PrismaClient, nodeEnv = process.env.NODE_ENV) {
  assertSafeSeedEnvironment(nodeEnv);

  const demoPasswordHash = await argon2.hash('Password123!', {
    type: argon2.argon2id,
  });

  const owner = await prismaClient.user.upsert({
    where: { email: 'owner@bookflow.local' },
    update: { name: 'Aarav Mehta', role: Role.OWNER },
    create: {
      name: 'Aarav Mehta',
      email: 'owner@bookflow.local',
      passwordHash: demoPasswordHash,
      role: Role.OWNER,
    },
  });

  const customer = await prismaClient.user.upsert({
    where: { email: 'customer@bookflow.local' },
    update: { name: 'Priya Sharma', role: Role.CUSTOMER },
    create: {
      name: 'Priya Sharma',
      email: 'customer@bookflow.local',
      passwordHash: demoPasswordHash,
      role: Role.CUSTOMER,
    },
  });

  const business = await prismaClient.business.upsert({
    where: { ownerId: owner.id },
    update: {
      name: 'Serene Studio',
      slug: 'serene-studio',
      timezone: 'Asia/Kolkata',
      category: 'Salon',
      description: 'Modern haircare and wellness studio in Bengaluru.',
    },
    create: {
      ownerId: owner.id,
      name: 'Serene Studio',
      slug: 'serene-studio',
      timezone: 'Asia/Kolkata',
      category: 'Salon',
      description: 'Modern haircare and wellness studio in Bengaluru.',
    },
  });

  let haircutService = await prismaClient.service.findFirst({
    where: { businessId: business.id, name: 'Haircut & Styling' },
  });

  if (!haircutService) {
    haircutService = await prismaClient.service.create({
      data: {
        businessId: business.id,
        name: 'Haircut & Styling',
        durationMin: 45,
        price: 600,
        active: true,
      },
    });
  }

  const existingConditioning = await prismaClient.service.findFirst({
    where: { businessId: business.id, name: 'Deep Conditioning Spa' },
  });

  if (!existingConditioning) {
    await prismaClient.service.create({
      data: {
        businessId: business.id,
        name: 'Deep Conditioning Spa',
        durationMin: 30,
        price: 450,
        active: true,
      },
    });
  }

  const existingLegacy = await prismaClient.service.findFirst({
    where: { businessId: business.id, name: 'Legacy Express Trim' },
  });

  if (!existingLegacy) {
    await prismaClient.service.create({
      data: {
        businessId: business.id,
        name: 'Legacy Express Trim',
        durationMin: 15,
        price: 250,
        active: false,
      },
    });
  }

  // Second demo business (Clinic) for directory browsing & cross-business testing
  const clinicOwner = await prismaClient.user.upsert({
    where: { email: 'clinic-owner@bookflow.local' },
    update: { name: 'Dr. Kavita Nair', role: Role.OWNER },
    create: {
      name: 'Dr. Kavita Nair',
      email: 'clinic-owner@bookflow.local',
      passwordHash: demoPasswordHash,
      role: Role.OWNER,
    },
  });

  const clinicBusiness = await prismaClient.business.upsert({
    where: { ownerId: clinicOwner.id },
    update: {
      name: 'Apex Care Clinic',
      slug: 'apex-care-clinic',
      timezone: 'Asia/Kolkata',
      category: 'Clinic',
      description: 'General medicine and preventive health consultations.',
    },
    create: {
      ownerId: clinicOwner.id,
      name: 'Apex Care Clinic',
      slug: 'apex-care-clinic',
      timezone: 'Asia/Kolkata',
      category: 'Clinic',
      description: 'General medicine and preventive health consultations.',
    },
  });

  const clinicService = await prismaClient.service.findFirst({
    where: { businessId: clinicBusiness.id, name: 'General Consultation' },
  });

  if (!clinicService) {
    await prismaClient.service.create({
      data: {
        businessId: clinicBusiness.id,
        name: 'General Consultation',
        durationMin: 30,
        price: 800,
        active: true,
      },
    });
  }

  const clinicAvailCount = await prismaClient.availability.count({
    where: { businessId: clinicBusiness.id },
  });

  if (clinicAvailCount === 0) {
    await prismaClient.availability.createMany({
      data: [1, 2, 3, 4, 5].map((weekday) => ({
        businessId: clinicBusiness.id,
        weekday,
        startTime: '10:00',
        endTime: '17:00',
      })),
    });
  }

  const existingAvailability = await prismaClient.availability.count({
    where: { businessId: business.id },
  });

  if (existingAvailability === 0) {
    // Monday (1) through Saturday (6), 09:00 to 18:00 in business timezone
    await prismaClient.availability.createMany({
      data: [1, 2, 3, 4, 5, 6].map((weekday) => ({
        businessId: business.id,
        weekday,
        startTime: '09:00',
        endTime: '18:00',
      })),
    });
  }

  const existingBookings = await prismaClient.booking.count({
    where: { businessId: business.id },
  });

  if (existingBookings === 0) {
    // Schedule a demo confirmed booking 2 days from now at 10:00 Asia/Kolkata
    let targetDay = DateTime.now().setZone(business.timezone).plus({ days: 2 }).startOf('day');
    if (targetDay.weekday === 7) {
      targetDay = targetDay.plus({ days: 1 });
    }
    const startsAt = targetDay.set({ hour: 10, minute: 0, second: 0, millisecond: 0 }).toUTC();
    const endsAt = startsAt.plus({ minutes: haircutService.durationMin });

    await prismaClient.booking.create({
      data: {
        businessId: business.id,
        serviceId: haircutService.id,
        customerId: customer.id,
        startsAt: startsAt.toJSDate(),
        endsAt: endsAt.toJSDate(),
        status: 'confirmed',
      },
    });

    // Also add a past completed booking for dashboard history views
    const pastDay = DateTime.now().setZone(business.timezone).minus({ days: 2 }).startOf('day');
    const pastStart = pastDay.set({ hour: 11, minute: 0, second: 0, millisecond: 0 }).toUTC();
    const pastEnd = pastStart.plus({ minutes: haircutService.durationMin });

    await prismaClient.booking.create({
      data: {
        businessId: business.id,
        serviceId: haircutService.id,
        customerId: customer.id,
        startsAt: pastStart.toJSDate(),
        endsAt: pastEnd.toJSDate(),
        status: 'completed',
      },
    });
  }

  return {
    ownerEmail: owner.email,
    customerEmail: customer.email,
    businessSlug: business.slug,
  };
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  const prisma = new PrismaClient();
  runSeed(prisma)
    .then((result) => {
      console.log('Seeded database:', result);
    })
    .catch((err) => {
      console.error('Seed failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
