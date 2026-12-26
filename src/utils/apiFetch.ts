export const CSRF_HEADER = 'X-Requested-With';
export const CSRF_VALUE = 'IKECodespace';

/**
 * Same-origin API fetch wrapper that attaches the X-Requested-With header
 * without mutating the global `window.fetch` property (which is getter-only
 * in some sandboxed preview runtimes).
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

  return globalThis.fetch(input, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
}
