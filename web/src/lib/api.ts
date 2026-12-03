export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, string[] | undefined>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, string[] | undefined>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let cachedCsrfToken: string | null = null;

async function fetchCsrfToken(): Promise<string> {
  const res = await fetch('/api/auth/csrf', {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new ApiError(res.status, 'CSRF_FETCH_FAILED', 'Failed to initialize security token');
  }
  const body = (await res.json()) as { csrfToken: string };
  cachedCsrfToken = body.csrfToken;
  return cachedCsrfToken;
}

export function clearCachedCsrfToken(): void {
  cachedCsrfToken = null;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const needsCsrf = MUTATING_METHODS.has(method);

  const runRequest = async (retryOnCsrf: boolean): Promise<T> => {
    const headers = new Headers(init.headers);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    if (needsCsrf) {
      const token = cachedCsrfToken ?? (await fetchCsrfToken());
      headers.set('x-csrf-token', token);
    }

    const res = await fetch(path, {
      ...init,
      method,
      headers,
      credentials: 'include',
      cache: 'no-store',
    });

    if (res.ok) {
      if (res.status === 204) {
        return undefined as T;
      }
      return (await res.json()) as T;
    }

    interface ErrorResponsePayload {
      error?: {
        code?: string;
        message?: string;
        details?: Record<string, string[] | undefined>;
      };
    }

    let errPayload: ErrorResponsePayload | null = null;
    try {
      errPayload = (await res.json()) as ErrorResponsePayload;
    } catch {
      errPayload = null;
    }

    const code = errPayload?.error?.code ?? 'REQUEST_FAILED';
    const message = errPayload?.error?.message ?? `Request failed (${res.status})`;
    const details = errPayload?.error?.details;

    if (res.status === 403 && code === 'CSRF_INVALID' && needsCsrf && retryOnCsrf) {
      cachedCsrfToken = await fetchCsrfToken();
      return runRequest(false);
    }

    throw new ApiError(res.status, code, message, details);
  };

  return runRequest(true);
}

/**
 * Validates that a post-auth returnTo path is a safe internal relative URL.
 */
export function sanitizeReturnTo(returnTo: string | null | undefined, fallback: string): string {
  if (!returnTo) return fallback;
  if (!returnTo.startsWith('/') || returnTo.startsWith('//')) {
    return fallback;
  }
  return returnTo;
}
