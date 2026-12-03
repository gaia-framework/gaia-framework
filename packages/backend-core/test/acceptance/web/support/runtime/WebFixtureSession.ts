import assert from 'node:assert/strict';
import { waitForSharedPromise } from '../../../../../src/shared/runtime/waitForSharedPromise.ts';

interface WebFixtureSessionOptions {
  fetch?: typeof fetch;
  now?: () => number;
}

type WebFixtureRequest = Pick<RequestInit, 'method' | 'body' | 'signal'>;

export async function createWebFixtureSession(
  base: string,
  origin: string,
  credentials: { email: string; password: string },
  options: WebFixtureSessionOptions = {},
) {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let cookies = new Map<string, string>();
  let csrfToken = '';
  let generation = 0;
  let refreshAt = 0;
  let refreshing: Promise<void> | undefined;

  function headers(): Record<string, string> {
    return { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      origin, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, 'Content-Type': 'application/json' };
  }

  async function authenticate(action: 'login' | 'refresh'): Promise<void> {
    const route = action === 'login' ? '/auth/login' : '/auth/session/refresh';
    const response = await send(`${base}/api/v1${route}`, { method: 'POST', headers: headers(),
      ...(action === 'login' ? { body: JSON.stringify(credentials) } : {}), signal: AbortSignal.timeout(15_000) });

    if (!response.ok) {
      await response.body?.cancel();

      throw new Error(`Web fixture session ${action} failed (${response.status})`);
    }

    const authentication = await readAuthentication(response);

    cookies = rotatedCookies(cookies, response.headers);
    csrfToken = authentication.csrfToken;

    const lead = Math.min(300, Math.max(30, Math.floor(authentication.expiresIn * 0.2)));

    refreshAt = now() + Math.max(1000, (authentication.expiresIn - lead) * 1000);
    generation += 1;
  }

  function refresh(): Promise<void> {
    refreshing ??= authenticate('refresh').finally(() => { refreshing = undefined; });

    return refreshing;
  }

  function dispatch(route: string, init: WebFixtureRequest): Promise<Response> {
    init.signal?.throwIfAborted();

    return send(`${base}/api/v1${route}`, { ...init, headers: headers() });
  }

  await authenticate('login');

  return async (route: string, init: WebFixtureRequest = {}): Promise<Response> => {
    assert(route.startsWith('/') && !route.startsWith('//'), 'Use a local web fixture API route');
    init.signal?.throwIfAborted();

    if (refreshing || now() >= refreshAt) await waitForSharedPromise(refresh(), init.signal ?? undefined);

    const previousGeneration = generation;
    const response = await dispatch(route, init);

    if (!canRetryExpiredRead(response, init.method ?? 'GET')) return response;

    await response.body?.cancel();

    if (generation === previousGeneration) await waitForSharedPromise(refresh(), init.signal ?? undefined);

    return dispatch(route, init);
  };
}

async function readAuthentication(response: Response): Promise<{ csrfToken: string; expiresIn: number }> {
  let value: unknown;

  try { value = await response.json(); } catch { throw new Error('Invalid web fixture session response'); }

  assert(value && typeof value === 'object' && 'csrfToken' in value
    && typeof value.csrfToken === 'string' && value.csrfToken.trim().length > 0,
    'Invalid web fixture session CSRF token');
  assert('expiresIn' in value && typeof value.expiresIn === 'number' && Number.isFinite(value.expiresIn)
    && value.expiresIn > 0, 'Invalid web fixture session lifetime');

  return { csrfToken: value.csrfToken, expiresIn: value.expiresIn };
}

function rotatedCookies(previous: ReadonlyMap<string, string>, headers: Headers): Map<string, string> {
  const next = new Map(previous);

  for (const cookie of headers.getSetCookie()) {
    const pair = cookie.split(';', 1)[0];
    const separator = pair.indexOf('=');

    assert(separator > 0, 'Invalid web fixture session cookie');

    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);

    if (value) next.set(name, value);
    else next.delete(name);
  }

  return next;
}

function canRetryExpiredRead(response: Response, method: string): boolean {
  if (method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD') return false;

  const challenge = response.headers.get('www-authenticate') ?? '';

  return response.status === 401 && challenge.startsWith('Bearer ') && challenge.includes('error="invalid_token"');
}
