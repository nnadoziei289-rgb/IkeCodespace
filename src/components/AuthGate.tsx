import { Lock, LogOut, ShieldAlert } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';

import { AUTH_EXPIRED_EVENT, apiFetch } from '../utils/apiFetch';

type AuthState = 'checking' | 'authenticated' | 'unauthenticated' | 'unconfigured';

export function AuthGate({ children }: { children: ReactNode }) {
  const [authState, setAuthState] = useState<AuthState>('checking');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const checkSession = useCallback(async () => {
    try {
      const res = await apiFetch('/api/auth/session');
      if (res.ok) {
        setAuthState('authenticated');
        setError(null);
        return;
      }
      if (res.status === 503) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setAuthState('unconfigured');
        setError(data.error ?? 'The server access token is not configured.');
        return;
      }
      setAuthState('unauthenticated');
    } catch {
      setAuthState('unauthenticated');
      setError('Could not reach the server to verify your session.');
    }
  }, []);

  useEffect(() => {
    void checkSession();

    const onAuthRequired = (ev: Event) => {
      const code = (ev as CustomEvent<string>).detail;
      if (code === 'ACCESS_TOKEN_NOT_CONFIGURED') {
        setAuthState('unconfigured');
        setError('The server access token is missing or shorter than 32 characters.');
      } else {
        setAuthState('unauthenticated');
      }
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onAuthRequired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onAuthRequired);
  }, [checkSession]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    const submitted = token.trim();
    if (!submitted) {
      setError('Enter your access token.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: submitted }),
      });
      if (res.ok) {
        setToken('');
        setAuthState('authenticated');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        retryAfterSec?: number;
      };
      if (res.status === 503) {
        setAuthState('unconfigured');
        setError(data.error ?? 'The server access token is not configured.');
      } else if (res.status === 429) {
        setError(
          data.retryAfterSec
            ? `Too many attempts. Try again in ${data.retryAfterSec}s.`
            : data.error ?? 'Too many login attempts. Please wait and try again.',
        );
      } else {
        setError(data.error ?? 'Invalid access token.');
      }
    } catch {
      setError('Network error while signing in.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear client state even if logout request fails
    }
    setToken('');
    setError(null);
    setAuthState('unauthenticated');
  };

  if (authState === 'checking') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Checking session...
      </div>
    );
  }

  if (authState === 'authenticated') {
    return (
      <>
        {children}
        <button
          type="button"
          onClick={() => void handleLogout()}
          title="Sign out"
          className="fixed bottom-3 left-3 z-50 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs font-medium text-slate-600 shadow-sm backdrop-blur transition hover:bg-slate-100 hover:text-slate-900"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </button>
      </>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
            {authState === 'unconfigured' ? (
              <ShieldAlert className="h-5 w-5" />
            ) : (
              <Lock className="h-5 w-5" />
            )}
          </div>
          <div>
            <h1 className="text-base font-semibold text-slate-900">IKECodespace</h1>
            <p className="text-xs text-slate-500">
              {authState === 'unconfigured'
                ? 'Server access token required'
                : 'Enter your access token to continue'}
            </p>
          </div>
        </div>

        {authState === 'unconfigured' ? (
          <div className="space-y-3">
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
              {error ??
                'Set a server access token (at least 32 characters) in Secrets to unlock this workspace.'}
            </p>
            <button
              type="button"
              onClick={() => void checkSession()}
              className="w-full rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
            >
              Retry
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
            <div>
              <label
                htmlFor="app-access-token"
                className="mb-1.5 block text-xs font-medium text-slate-700"
              >
                Access token
              </label>
              <input
                id="app-access-token"
                type="password"
                autoComplete="current-password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste your access token"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                disabled={submitting}
                autoFocus
              />
            </div>

            {error && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || !token.trim()}
              className="w-full rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>

            <p className="text-[11px] leading-relaxed text-slate-400">
              Verified on the server only and stored in an HttpOnly session cookie.
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
