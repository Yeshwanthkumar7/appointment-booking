import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import argon2 from 'argon2';
import { PrismaClient, Role } from '@prisma/client';
import { DateTime } from 'luxon';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const prisma = new PrismaClient();

async function main() {
  const demoPasswordHash = await argon2.hash('Password123!', {
    type: argon2.argon2id,
  });

  const owner = await prisma.user.upsert({
    where: { email: 'owner@bookflow.local' },
    update: { name: 'Aarav Mehta', role: Role.OWNER },
    create: {
      name: 'Aarav Mehta',
      email: 'owner@bookflow.local',
      passwordHash: demoPasswordHash,
      role: Role.OWNER,
    },
  });

  const customer = await prisma.user.upsert({
    where: { email: 'customer@bookflow.local' },
    update: { name: 'Priya Sharma', role: Role.CUSTOMER },
    create: {
      name: 'Priya Sharma',
      email: 'customer@bookflow.local',
      passwordHash: demoPasswordHash,
      role: Role.CUSTOMER,
    },
  });

  const business = await prisma.business.upsert({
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

  let haircutService = await prisma.service.findFirst({
    where: { businessId: business.id, name: 'Haircut & Styling' },
  });

  if (!haircutService) {
    haircutService = await prisma.service.create({
      data: {
        businessId: business.id,
        name: 'Haircut & Styling',
        durationMin: 45,
        price: 600,
        active: true,
      },
    });
  }

  const existingConditioning = await prisma.service.findFirst({
    where: { businessId: business.id, name: 'Deep Conditioning Spa' },
  });

  if (!existingConditioning) {
    await prisma.service.create({
      data: {
        businessId: business.id,
        name: 'Deep Conditioning Spa',
        durationMin: 30,
        price: 450,
        active: true,
      },
    });
  }

  const existingAvailability = await prisma.availability.count({
    where: { businessId: business.id },
  });

  if (existingAvailability === 0) {
    // Monday (1) through Saturday (6), 09:00 to 18:00 in business timezone
    await prisma.availability.createMany({
      data: [1, 2, 3, 4, 5, 6].map((weekday) => ({
        businessId: business.id,
        weekday,
        startTime: '09:00',
        endTime: '18:00',
      })),
    });
  }

  const existingBookings = await prisma.booking.count({
    where: { businessId: business.id },
  });

  if (existingBookings === 0) {
    // Schedule a demo confirmed booking 2 days from now at 10:00 Asia/Kolkata
    let targetDay = DateTime.now().setZone(business.timezone).plus({ days: 2 }).startOf('day');
    if (targetDay.weekday === 7) {
      // Avoid Sunday if closed
      targetDay = targetDay.plus({ days: 1 });
    }
    const startsAt = targetDay.set({ hour: 10, minute: 0, second: 0, millisecond: 0 }).toUTC();
    const endsAt = startsAt.plus({ minutes: haircutService.durationMin });

    await prisma.booking.create({
      data: {
        businessId: business.id,
        serviceId: haircutService.id,
        customerId: customer.id,
        startsAt: startsAt.toJSDate(),
        endsAt: endsAt.toJSDate(),
        status: 'confirmed',
      },
    });
  }

  console.log('Seeded database:', {
    ownerEmail: owner.email,
    customerEmail: customer.email,
    businessSlug: business.slug,
  });
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
