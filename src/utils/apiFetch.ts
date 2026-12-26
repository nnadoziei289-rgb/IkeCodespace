export const CSRF_HEADER = 'X-Requested-With';
export const CSRF_VALUE = 'IKECodespace';
export const AUTH_EXPIRED_EVENT = 'ike-auth-required';

/**
 * Same-origin API fetch wrapper that attaches the CSRF header and session
 * cookie without mutating the global `window.fetch` property (which is
 * getter-only in some sandboxed preview runtimes).
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.pathname + input.search
        : input.url;

  const isSameOriginApi =
    rawUrl.startsWith('/api/') ||
    (typeof window !== 'undefined' && rawUrl.startsWith(`${window.location.origin}/api/`));

  if (!isSameOriginApi) {
    return globalThis.fetch(input, init);
  }

  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  if (!headers.has(CSRF_HEADER)) {
    headers.set(CSRF_HEADER, CSRF_VALUE);
  }

  const res = await globalThis.fetch(input, {
    ...init,
    credentials: 'same-origin',
    headers,
  });

  const isAuthProbe =
    rawUrl.includes('/api/auth/session') ||
    rawUrl.includes('/api/auth/login') ||
    rawUrl.includes('/api/health');

  if (typeof window !== 'undefined' && !isAuthProbe && (res.status === 401 || res.status === 503)) {
    try {
      const clone = res.clone();
      const data = (await clone.json()) as { code?: string };
      if (
        data?.code === 'AUTH_REQUIRED' ||
        data?.code === 'AUTH_INVALID' ||
        data?.code === 'ACCESS_TOKEN_NOT_CONFIGURED'
      ) {
        window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: data.code }));
      }
    } catch {
      if (res.status === 401) {
        window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: 'AUTH_REQUIRED' }));
      }
    }
  }

  return res;
}
