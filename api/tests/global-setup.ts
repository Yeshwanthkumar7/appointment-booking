import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const apiDir = path.resolve(__dirname, '..');
const rootEnvPath = path.resolve(apiDir, '../.env');

if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

function getTestDatabaseUrl(): string {
  const url =
    process.env.TEST_DATABASE_URL ||
    'postgresql://apbooking:apbooking_dev_password@localhost:5432/apbooking_test?schema=public';
  if (!url.includes('test')) {
    throw new Error(`TEST_DATABASE_URL must point to a dedicated test database, got: ${url}`);
  }
  return url;
}

export default async function globalSetup() {
  const testDbUrl = getTestDatabaseUrl();
  const parsed = new URL(testDbUrl);
  const testDbName = parsed.pathname.replace(/^\//, '');

  // Connect to the maintenance "postgres" database to create apbooking_test if missing
  const adminUrl = new URL(testDbUrl);
  adminUrl.pathname = '/postgres';

  const adminPrisma = new PrismaClient({
    datasources: { db: { url: adminUrl.toString() } },
  });

  try {
    const existing = await adminPrisma.$queryRawUnsafe<Array<{ datname: string }>>(
      `SELECT datname FROM pg_database WHERE datname = $1`,
      testDbName,
    );
    if (existing.length === 0) {
      const safeName = testDbName.replace(/[^a-zA-Z0-9_]/g, '');
      await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${safeName}"`);
    }
  } finally {
    await adminPrisma.$disconnect();
  }

  // Apply all Prisma migrations (including btree_gist exclusion constraint) to the test DB
  const prismaCliJs = path.resolve(apiDir, '../node_modules/prisma/build/index.js');

  execFileSync(process.execPath, [prismaCliJs, 'migrate', 'deploy'], {
    cwd: apiDir,
    env: {
      ...process.env,
      DATABASE_URL: testDbUrl,
    },
    stdio: 'pipe',
  });
}
