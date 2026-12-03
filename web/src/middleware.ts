import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const requestHeaders = new Headers(request.headers);
  const proxySecret = process.env.INTERNAL_PROXY_SECRET;

  // Strip any client-supplied internal proxy header, then stamp the server's secret
  requestHeaders.delete('x-internal-proxy-secret');
  if (proxySecret) {
    requestHeaders.set('x-internal-proxy-secret', proxySecret);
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
