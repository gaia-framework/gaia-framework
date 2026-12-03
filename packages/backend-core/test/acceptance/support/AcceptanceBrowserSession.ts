import assert from 'node:assert/strict';

export interface AcceptanceBrowserSessionOptions {
  fetch?: typeof fetch;
  onRefresh?: () => void;
}

interface BrowserAuthentication {
  csrfToken: string;
  expiresIn: number;
}

export async function createAcceptanceBrowserSession(
  base: string,
  credentials: { email: string; password: string },
  options: AcceptanceBrowserSessionOptions = {},
) {
  const send = options.fetch ?? fetch;
  const cookies = new Map<string, string>();
  let csrfToken = '';
  let generation = 0;
  let refreshAt = 0;
  let refreshing: Promise<void> | undefined;

  function headers(): Record<string, string> {
    return { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '), origin: base,
      'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, 'Content-Type': 'application/json' };
  }

  function receiveCookies(response: Response): void {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0];
      const separator = pair.indexOf('=');
      assert(separator > 0, 'The isolated backend returned an invalid cookie');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
  }

  async function json<T>(response: Response, route: string): Promise<T> {
    if (response.status === 204) return undefined as T;
    const result: unknown = await response.json();
    assert(response.ok, `${route}: ${response.status} ${JSON.stringify(result)}`);
    return result as T;
  }

  async function authenticate(route: string, body?: unknown): Promise<void> {
    const response = await send(`${base}/api/v1${route}`, { method: 'POST', headers: headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
    receiveCookies(response);
    const result = await json<BrowserAuthentication>(response, route);
    assert(typeof result.csrfToken === 'string' && result.csrfToken.length > 0, 'Browser authentication requires a CSRF token');
    assert(typeof result.expiresIn === 'number' && Number.isFinite(result.expiresIn) && result.expiresIn > 0,
      'Browser authentication requires a positive session lifetime');
    csrfToken = result.csrfToken;
    // Match the browser SDK's refresh lead without a background timer.
    const leadSeconds = Math.min(300, Math.max(30, Math.floor(result.expiresIn * 0.2)));
    refreshAt = Date.now() + Math.max(1_000, (result.expiresIn - leadSeconds) * 1_000);
    generation += 1;
  }

  async function refresh(): Promise<void> {
    refreshing ??= authenticate('/auth/session/refresh').then(() => options.onRefresh?.())
      .finally(() => { refreshing = undefined; });
    await refreshing;
  }

  function apiRequest(route: string, body?: unknown, method?: string): Promise<Response> {
    return send(`${base}/api/v1${route}`, { headers: headers(), method: method ?? (body === undefined ? 'GET' : 'POST'),
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  }

  await authenticate('/auth/login', credentials);
  return async <T>(route: string, body?: unknown, method?: string): Promise<T> => {
    if (Date.now() >= refreshAt) await refresh();
    const previousGeneration = generation;
    let response = await apiRequest(route, body, method);
    const challenge = response.headers.get('www-authenticate') ?? '';
    if (response.status === 401 && challenge.startsWith('Bearer ') && challenge.includes('error="invalid_token"')) {
      await response.body?.cancel();
      if (generation === previousGeneration) await refresh();
      response = await apiRequest(route, body, method);
    }
    return json<T>(response, route);
  };
}
