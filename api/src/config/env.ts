import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load root .env when running from /api or monorepo root
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const DEV_PLACEHOLDER_SECRETS = new Set([
  'dev-session-secret-change-me-in-production-32chars',
  'dev-csrf-secret-change-me-in-production-32chars',
  'dev-internal-proxy-secret-change-me-32chars',
]);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
    WEB_ORIGIN: z.url().default('http://localhost:3000'),
    SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
    CSRF_SECRET: z.string().min(16, 'CSRF_SECRET must be at least 16 characters'),
    INTERNAL_PROXY_SECRET: z
      .string()
      .min(16, 'INTERNAL_PROXY_SECRET must be at least 16 characters'),
    TRUSTED_PROXY_IPS: z.string().default(''),
    RUN_WORKER: z
      .preprocess(
        (val) => (val === undefined || val === '' ? 'false' : String(val).trim().toLowerCase()),
        z.enum(['true', 'false']),
      )
      .transform((v) => v === 'true'),
    MAIL_FROM: z.string().default('BookFlow <noreply@bookflow.local>'),
    MAIL_TRANSPORT: z.enum(['console']).default('console'),
  })
  .superRefine((val, ctx) => {
    if (val.NODE_ENV === 'production') {
      if (DEV_PLACEHOLDER_SECRETS.has(val.SESSION_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['SESSION_SECRET'],
          message: 'SESSION_SECRET must not use the example placeholder in production',
        });
      }
      if (DEV_PLACEHOLDER_SECRETS.has(val.CSRF_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['CSRF_SECRET'],
          message: 'CSRF_SECRET must not use the example placeholder in production',
        });
      }
      if (DEV_PLACEHOLDER_SECRETS.has(val.INTERNAL_PROXY_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['INTERNAL_PROXY_SECRET'],
          message: 'INTERNAL_PROXY_SECRET must not use the example placeholder in production',
        });
      }
      if (val.SESSION_SECRET === val.CSRF_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['CSRF_SECRET'],
          message: 'CSRF_SECRET must be distinct from SESSION_SECRET in production',
        });
      }
    }
  });

export function parseEnv(raw: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    console.error('Invalid environment configuration:', z.flattenError(parsed.error).fieldErrors);
    throw new Error('Invalid environment variables');
  }
  return parsed.data;
}

export const env = parseEnv(process.env);
