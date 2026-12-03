import { Router } from 'express';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { Prisma, Role } from '@prisma/client';
import { z } from 'zod';
import { resolveClientIp } from '../lib/client-ip.js';
import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  verifySignedSessionCookie,
} from '../lib/session.js';
import { requireAuth } from '../middleware/auth.js';
import { issueCsrfToken } from '../middleware/csrf.js';

// Precomputed dummy Argon2id hash to equalize timing when login email does not exist
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRmb3J0aW1pbmc$Q8f9u4K9x6zG2qG8rN1x1uX9vZ1N2wR4x9uV7yL8pQ';

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z
    .string()
    .trim()
    .max(255)
    .pipe(z.email('Invalid email address'))
    .transform((v) => v.toLowerCase()),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
  role: z.enum([Role.OWNER, Role.CUSTOMER]),
});

const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .max(255)
    .pipe(z.email('Invalid email address'))
    .transform((v) => v.toLowerCase()),
  password: z.string().min(1, 'Password is required').max(128),
});

export interface AuthRouterOptions {
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

export function createAuthRouter(options: AuthRouterOptions = {}): Router {
  const router = Router();

  const authRateLimiter = rateLimit({
    windowMs: options.rateLimitWindowMs ?? 15 * 60 * 1000,
    max: options.rateLimitMax ?? 15,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => resolveClientIp(req),
    handler: (_req, _res, next) => {
      next(
        new AppError(
          429,
          'RATE_LIMITED',
          'Too many authentication attempts, please try again later',
        ),
      );
    },
  });

  router.get('/csrf', issueCsrfToken);

  router.post('/register', authRateLimiter, async (req, res, next) => {
    try {
      const data = registerSchema.parse(req.body);

      const existing = await prisma.user.findUnique({
        where: { email: data.email },
        select: { id: true },
      });
      if (existing) {
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
      }

      const passwordHash = await argon2.hash(data.password, {
        type: argon2.argon2id,
      });

      const user = await prisma.user
        .create({
          data: {
            name: data.name,
            email: data.email,
            passwordHash,
            role: data.role,
          },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
        })
        .catch((err: unknown) => {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
          }
          throw err;
        });

      const previousSessionId = verifySignedSessionCookie(
        req.cookies?.[SESSION_COOKIE_NAME] as string | undefined,
      );
      if (previousSessionId) {
        await deleteSession(previousSessionId);
      }

      const sessionId = await createSession(user.id, user.role);
      setSessionCookie(res, sessionId);

      res.status(201).json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authRateLimiter, async (req, res, next) => {
    try {
      const data = loginSchema.parse(req.body);

      const user = await prisma.user.findUnique({
        where: { email: data.email },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          passwordHash: true,
        },
      });

      if (!user) {
        await argon2.verify(DUMMY_PASSWORD_HASH, data.password).catch(() => false);
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const validPassword = await argon2.verify(user.passwordHash, data.password);
      if (!validPassword) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      // Always rotate session on login: delete any prior session and issue a brand-new session ID
      const previousSessionId = verifySignedSessionCookie(
        req.cookies?.[SESSION_COOKIE_NAME] as string | undefined,
      );
      if (previousSessionId) {
        await deleteSession(previousSessionId);
      }

      const sessionId = await createSession(user.id, user.role);
      setSessionCookie(res, sessionId);

      res.status(200).json({
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      const rawCookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const sessionId = verifySignedSessionCookie(rawCookie);
      if (sessionId) {
        await deleteSession(sessionId);
      }
      clearSessionCookie(res);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.status(200).json({ user: req.user });
  });

  return router;
}
