import argon2 from 'argon2';
import { PrismaClient, Role } from '@prisma/client';
import { z } from 'zod';

const DISALLOWED_DEMO_PASSWORDS = new Set([
  'password123!',
  'password1234',
  'changeme1234',
  'changeme123456',
  '123456789012',
]);

const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters')
  .refine((val) => !DISALLOWED_DEMO_PASSWORDS.has(val.trim().toLowerCase()), {
    message: 'Refusing weak or default placeholder password for production demo owner',
  });

const emailSchema = z
  .string()
  .trim()
  .max(255)
  .pipe(z.email('Invalid owner email address'))
  .transform((v) => v.toLowerCase());

const demoSeedEnvSchema = z
  .object({
    DEMO_OWNER_EMAIL: emailSchema.default('demo-salon@bookflow.example'),
    DEMO_OWNER_PASSWORD: passwordSchema,
    DEMO_CLINIC_OWNER_EMAIL: emailSchema.default('demo-clinic@bookflow.example'),
    DEMO_CLINIC_OWNER_PASSWORD: passwordSchema,
  })
  .superRefine((val, ctx) => {
    if (val.DEMO_OWNER_EMAIL === val.DEMO_CLINIC_OWNER_EMAIL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DEMO_CLINIC_OWNER_EMAIL'],
        message: 'DEMO_CLINIC_OWNER_EMAIL must differ from DEMO_OWNER_EMAIL',
      });
    }
  });

interface DemoServiceSpec {
  name: string;
  durationMin: number;
  price: number;
  active: boolean;
}

interface DemoBusinessSpec {
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
  name: string;
  slug: string;
  timezone: string;
  category: string;
  description: string;
  services: DemoServiceSpec[];
  hours: Array<{ weekday: number; startTime: string; endTime: string }>;
}

export interface ProductionDemoSeedSummary {
  businesses: Array<{
    id: string;
    name: string;
    slug: string;
    ownerId: string;
    ownerEmail: string;
    serviceCount: number;
    availabilityCount: number;
  }>;
}

async function upsertDemoBusiness(
  prismaClient: PrismaClient,
  spec: DemoBusinessSpec,
): Promise<ProductionDemoSeedSummary['businesses'][number]> {
  const existingOwner = await prismaClient.user.findUnique({
    where: { email: spec.ownerEmail },
  });

  let passwordHash: string;
  if (existingOwner) {
    const matchesExisting = await argon2
      .verify(existingOwner.passwordHash, spec.ownerPassword)
      .catch(() => false);
    passwordHash = matchesExisting
      ? existingOwner.passwordHash
      : await argon2.hash(spec.ownerPassword, { type: argon2.argon2id });
  } else {
    passwordHash = await argon2.hash(spec.ownerPassword, { type: argon2.argon2id });
  }

  const owner = await prismaClient.user.upsert({
    where: { email: spec.ownerEmail },
    update: {
      name: spec.ownerName,
      role: Role.OWNER,
      passwordHash,
    },
    create: {
      name: spec.ownerName,
      email: spec.ownerEmail,
      passwordHash,
      role: Role.OWNER,
    },
  });

  const slugOwner = await prismaClient.business.findUnique({
    where: { slug: spec.slug },
    select: { ownerId: true },
  });
  if (slugOwner && slugOwner.ownerId !== owner.id) {
    throw new Error(
      `Business slug "${spec.slug}" is already assigned to another owner (${slugOwner.ownerId}).`,
    );
  }

  const business = await prismaClient.business.upsert({
    where: { ownerId: owner.id },
    update: {
      name: spec.name,
      slug: spec.slug,
      timezone: spec.timezone,
      category: spec.category,
      description: spec.description,
    },
    create: {
      ownerId: owner.id,
      name: spec.name,
      slug: spec.slug,
      timezone: spec.timezone,
      category: spec.category,
      description: spec.description,
    },
  });

  for (const svc of spec.services) {
    const existingService = await prismaClient.service.findFirst({
      where: { businessId: business.id, name: svc.name },
      orderBy: { id: 'asc' },
    });

    if (existingService) {
      await prismaClient.service.update({
        where: { id: existingService.id },
        data: {
          durationMin: svc.durationMin,
          price: svc.price,
          active: svc.active,
        },
      });
    } else {
      await prismaClient.service.create({
        data: {
          businessId: business.id,
          name: svc.name,
          durationMin: svc.durationMin,
          price: svc.price,
          active: svc.active,
        },
      });
    }
  }

  const existingAvailability = await prismaClient.availability.count({
    where: { businessId: business.id },
  });
  if (existingAvailability === 0) {
    await prismaClient.availability.createMany({
      data: spec.hours.map((interval) => ({
        businessId: business.id,
        weekday: interval.weekday,
        startTime: interval.startTime,
        endTime: interval.endTime,
      })),
    });
  }

  const [serviceCount, availabilityCount] = await Promise.all([
    prismaClient.service.count({ where: { businessId: business.id } }),
    prismaClient.availability.count({ where: { businessId: business.id } }),
  ]);

  return {
    id: business.id,
    name: business.name,
    slug: business.slug,
    ownerId: owner.id,
    ownerEmail: owner.email,
    serviceCount,
    availabilityCount,
  };
}

/**
 * Safely seeds demo businesses, services, and weekly hours for production/staging
 * without creating public customer accounts, sample bookings, or hardcoded passwords.
 * Safe to execute repeatedly (idempotent).
 */
export async function runProductionDemoSeed(
  prismaClient: PrismaClient,
  rawEnv: NodeJS.ProcessEnv = process.env,
  options: { slugSuffix?: string } = {},
): Promise<ProductionDemoSeedSummary> {
  const parsed = demoSeedEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const fieldErrors = z.flattenError(parsed.error).fieldErrors;
    throw new Error(
      `Invalid demo seed configuration: ${JSON.stringify(fieldErrors)}. Set DEMO_OWNER_PASSWORD and DEMO_CLINIC_OWNER_PASSWORD (>= 12 chars).`,
    );
  }

  const suffix = options.slugSuffix ? `-${options.slugSuffix}` : '';
  const cfg = parsed.data;
  const specs: DemoBusinessSpec[] = [
    {
      ownerName: 'Aarav Mehta',
      ownerEmail: cfg.DEMO_OWNER_EMAIL,
      ownerPassword: cfg.DEMO_OWNER_PASSWORD,
      name: 'Serene Studio',
      slug: `serene-studio${suffix}`,
      timezone: 'Asia/Kolkata',
      category: 'Salon',
      description: 'Modern haircare and wellness studio in Bengaluru.',
      services: [
        { name: 'Haircut & Styling', durationMin: 45, price: 600, active: true },
        { name: 'Deep Conditioning Spa', durationMin: 30, price: 450, active: true },
        { name: 'Legacy Express Trim', durationMin: 15, price: 250, active: false },
      ],
      hours: [1, 2, 3, 4, 5, 6].map((weekday) => ({
        weekday,
        startTime: '09:00',
        endTime: '18:00',
      })),
    },
    {
      ownerName: 'Dr. Kavita Nair',
      ownerEmail: cfg.DEMO_CLINIC_OWNER_EMAIL,
      ownerPassword: cfg.DEMO_CLINIC_OWNER_PASSWORD,
      name: 'Apex Care Clinic',
      slug: `apex-care-clinic${suffix}`,
      timezone: 'Asia/Kolkata',
      category: 'Clinic',
      description: 'General medicine and preventive health consultations.',
      services: [
        { name: 'General Consultation', durationMin: 30, price: 800, active: true },
      ],
      hours: [1, 2, 3, 4, 5].map((weekday) => ({
        weekday,
        startTime: '10:00',
        endTime: '17:00',
      })),
    },
  ];

  const businesses: ProductionDemoSeedSummary['businesses'] = [];
  for (const spec of specs) {
    businesses.push(await upsertDemoBusiness(prismaClient, spec));
  }

  return { businesses };
}
