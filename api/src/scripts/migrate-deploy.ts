import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootEnvPath = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}
dotenv.config();

const require = createRequire(import.meta.url);
const prismaEntrypoint = require.resolve('prisma/build/index.js');
const schemaPath = path.resolve(__dirname, '../../prisma/schema.prisma');

const migrationUrl = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
if (!migrationUrl) {
  console.error('Migration failed: set DIRECT_DATABASE_URL or DATABASE_URL.');
  process.exit(1);
}

const usedDirect = Boolean(process.env.DIRECT_DATABASE_URL);
console.log(
  `[DB MIGRATE] Running prisma migrate deploy using ${
    usedDirect ? 'DIRECT_DATABASE_URL' : 'DATABASE_URL'
  }...`,
);

if (!usedDirect && migrationUrl.includes('-pooler')) {
  console.warn(
    '[DB MIGRATE] Warning: DATABASE_URL contains "-pooler". Neon migrations should use the direct (unpooled) connection string in DIRECT_DATABASE_URL.',
  );
}

execFileSync(
  process.execPath,
  [prismaEntrypoint, 'migrate', 'deploy', '--schema', schemaPath],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: migrationUrl,
    },
  },
);
