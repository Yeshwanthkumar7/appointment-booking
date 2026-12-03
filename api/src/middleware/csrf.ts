import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

export const CSRF_COOKIE_NAME = 'apb_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function createSignedCsrfToken(): string {
  const nonce = crypto.randomBytes(32).toString('hex');
  const sig = crypto
    .createHmac('sha256', env.CSRF_SECRET)
    .update(nonce)
    .digest('base64url');
  return `${nonce}.${sig}`;
}

function isValidSignedCsrfToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [nonce, providedSig] = parts;
  if (!nonce || !providedSig) return false;

  const expectedSig = crypto
    .createHmac('sha256', env.CSRF_SECRET)
    .update(nonce)
    .digest('base64url');

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function constantTimeMatch(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr);
  const b = Buffer.from(bStr);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function issueCsrfToken(_req: Request, res: Response): void {
  const token = createSignedCsrfToken();
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: 1000 * 60 * 60 * 24, // 24 hours
  });
  res.status(200).json({ csrfToken: token });
}

export function verifyCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const cookieToken = req.cookies?.[CSRF_COOKIE_NAME] as string | undefined;
  const headerToken = req.get(CSRF_HEADER_NAME);

  if (
    !cookieToken ||
    !headerToken ||
    !isValidSignedCsrfToken(cookieToken) ||
    !isValidSignedCsrfToken(headerToken) ||
    !constantTimeMatch(cookieToken, headerToken)
  ) {
    next(new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token'));
    return;
  }

  next();
}
