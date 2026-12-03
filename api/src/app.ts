import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import { verifyCsrf } from './middleware/csrf.js';
import { createAuthRouter, type AuthRouterOptions } from './routes/auth.js';
import { createAvailabilityRouter } from './routes/availability.js';
import { createBookingsRouter } from './routes/bookings.js';
import { createBusinessesRouter } from './routes/businesses.js';
import { createServicesRouter } from './routes/services.js';

export interface AppOptions {
  authRateLimit?: AuthRouterOptions;
}

export function createApp(options: AppOptions = {}) {
  const app = express();

  // Never blindly trust X-Forwarded-For; client IP resolution is handled
  // explicitly via resolveClientIp() only when INTERNAL_PROXY_SECRET is verified.
  app.set('trust proxy', false);
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Enforce CSRF token validation on all state-changing /api requests
  app.use('/api', verifyCsrf);

  app.get('/api/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      if (redis.status === 'wait') {
        await redis.connect();
      }
      const redisPong = await redis.ping();
      const redisUp = redisPong === 'PONG';

      res.status(redisUp ? 200 : 503).json({
        status: redisUp ? 'ok' : 'degraded',
        services: {
          database: 'up',
          redis: redisUp ? 'up' : 'degraded',
        },
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Database or Redis health check failed',
        },
      });
    }
  });

  app.use('/api/auth', createAuthRouter(options.authRateLimit));
  app.use('/api/businesses', createBusinessesRouter());
  app.use('/api/services', createServicesRouter());
  app.use('/api/availability', createAvailabilityRouter());
  app.use('/api/bookings', createBookingsRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
