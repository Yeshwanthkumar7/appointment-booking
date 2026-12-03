import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

function extractClientIp(request: NextRequest): string | null {
  const platformIp =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-vercel-forwarded-for') ||
    request.headers.get('x-real-ip');

  if (platformIp) {
    return platformIp.split(',')[0].trim() || null;
  }

  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  return null;
}

export function proxy(request: NextRequest) {
  const requestHeaders = new Headers(request.headers);
  const proxySecret = process.env.INTERNAL_PROXY_SECRET;

  // Strip any client-supplied internal headers before stamping trusted proxy headers
  requestHeaders.delete('x-internal-proxy-secret');
  requestHeaders.delete('x-forwarded-client-ip');

  if (proxySecret) {
    requestHeaders.set('x-internal-proxy-secret', proxySecret);
    const clientIp = extractClientIp(request);
    if (clientIp) {
      requestHeaders.set('x-forwarded-client-ip', clientIp);
    }
  }

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
}

export const config = {
  matcher: '/api/:path*',
};
