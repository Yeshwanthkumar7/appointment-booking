import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { runProductionDemoSeed } from '../lib/demo-seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootEnvPath = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}
dotenv.config();

async function main() {
  const prisma = new PrismaClient();
  try {
    const result = await runProductionDemoSeed(prisma, process.env);
    console.log('Seeded production demo catalog:', JSON.stringify(result));
  } catch (err) {
    console.error('Production demo seed failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
