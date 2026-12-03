import crypto from 'node:crypto';
import type { CookieOptions, Response } from 'express';
import type { Role } from '@prisma/client';
import { env } from '../config/env.js';
import { redis } from './redis.js';

export const SESSION_COOKIE_NAME = 'apb_sid';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const SESSION_KEY_PREFIX = 'session:';

export interface SessionData {
  userId: string;
  role: Role;
  createdAt: string;
}

function signSessionId(sessionId: string): string {
  const sig = crypto
    .createHmac('sha256', env.SESSION_SECRET)
    .update(sessionId)
    .digest('base64url');
  return `${sessionId}.${sig}`;
}

export function verifySignedSessionCookie(cookieValue: string | undefined): string | null {
  if (!cookieValue) return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;

  const [sessionId, providedSig] = parts;
  if (!sessionId || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', env.SESSION_SECRET)
    .update(sessionId)
    .digest('base64url');

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  return sessionId;
}

async function ensureRedisConnected(): Promise<void> {
  if (redis.status === 'wait') {
    await redis.connect();
  }
}

export async function createSession(userId: string, role: Role): Promise<string> {
  await ensureRedisConnected();
  const sessionId = crypto.randomBytes(32).toString('hex');
  const data: SessionData = {
    userId,
    role,
    createdAt: new Date().toISOString(),
  };
  await redis.set(
    `${SESSION_KEY_PREFIX}${sessionId}`,
    JSON.stringify(data),
    'EX',
    SESSION_TTL_SECONDS,
  );
  return sessionId;
}

export async function getSession(sessionId: string): Promise<SessionData | null> {
  await ensureRedisConnected();
  const raw = await redis.get(`${SESSION_KEY_PREFIX}${sessionId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionData;
  } catch {
    return null;
  }
}

export async function deleteSession(sessionId: string): Promise<void> {
  await ensureRedisConnected();
  await redis.del(`${SESSION_KEY_PREFIX}${sessionId}`);
}

function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_TTL_SECONDS * 1000,
  };
}

export function setSessionCookie(res: Response, sessionId: string): void {
  res.cookie(SESSION_COOKIE_NAME, signSessionId(sessionId), sessionCookieOptions());
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
  });
}
