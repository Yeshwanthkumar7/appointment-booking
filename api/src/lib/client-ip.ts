import crypto from 'node:crypto';
import net from 'node:net';
import type { Request } from 'express';
import { env } from '../config/env.js';

export const INTERNAL_PROXY_HEADER = 'x-internal-proxy-secret';

function constantTimeEqual(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr);
  const b = Buffer.from(bStr);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function normalizeIp(raw: string | undefined): string {
  if (!raw) return 'unknown';
  const trimmed = raw.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

export function isTrustedProxyRequest(req: Request): boolean {
  const providedSecret = req.get(INTERNAL_PROXY_HEADER);
  if (!providedSecret) return false;
  return constantTimeEqual(providedSecret, env.INTERNAL_PROXY_SECRET);
}

/**
 * Resolves the client IP safely for rate limiting.
 * - Direct requests without a valid internal proxy secret ignore X-Forwarded-For,
 *   preventing clients from spoofing headers to bypass rate limits.
 * - Requests proxied via Next.js (verified with INTERNAL_PROXY_SECRET) read the
 *   rightmost non-proxy IP in X-Forwarded-For so users behind Next.js do not
 *   collapse into a single rate-limit bucket and cannot spoof leftmost entries.
 */
export function resolveClientIp(req: Request): string {
  const peerIp = normalizeIp(req.socket.remoteAddress);

  if (!isTrustedProxyRequest(req)) {
    return peerIp;
  }

  const trustedProxySet = new Set(
    env.TRUSTED_PROXY_IPS.split(',')
      .map((s) => normalizeIp(s))
      .filter(Boolean),
  );

  const xff = req.get('x-forwarded-for');
  if (xff) {
    const candidates = xff
      .split(',')
      .map((part) => normalizeIp(part))
      .filter((ip) => net.isIP(ip) !== 0);

    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const candidate = candidates[i];
      if (!trustedProxySet.has(candidate)) {
        return candidate;
      }
    }
  }

  const xRealIp = normalizeIp(req.get('x-real-ip'));
  if (net.isIP(xRealIp) !== 0 && !trustedProxySet.has(xRealIp)) {
    return xRealIp;
  }

  return peerIp;
}
