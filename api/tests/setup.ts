import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootEnvPath = path.resolve(__dirname, '../../.env');

if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

const testDbUrl =
  process.env.TEST_DATABASE_URL ||
  'postgresql://apbooking:apbooking_dev_password@localhost:5432/apbooking_test?schema=public';

if (!testDbUrl.includes('test')) {
  throw new Error(`Refusing to run tests against non-test database: ${testDbUrl}`);
}

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = testDbUrl;
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/1';
