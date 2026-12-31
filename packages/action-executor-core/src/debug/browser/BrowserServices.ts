import { requireCode } from '../Guard.js';

// Match the original request target exactly. Query values are selectors for
// operator-configured routes and are never copied into the upstream URL.
function validRoute(route: unknown): route is string {
  if (typeof route !== 'string' || route.length > 256) return false;
  const [path, query, extra] = route.split('?');
  if (extra !== undefined || !/^\/api\/[\w-]+(?:\/[\w-]+)*$/.test(path)) return false;
  if (query === undefined) return true;
  const keys = new Set<string>();
  const pairs = query.split('&');
  if (pairs.length > 8) return false;
  return pairs.every((pair) => {
    const match = /^([\w.-]+)=([\w.~-]+)$/.exec(pair);
    if (!match || keys.has(match[1])) return false;
    keys.add(match[1]);
    return true;
  });
}

export type ServiceScope = { sessionId: string; owner: string };
type Route = { endpoint: URL; grant?: { variable: string; expires: number } };

// Only operators choose a URL. A project can request one named route, but
// cannot provide headers, redirect the request, or append query parameters.
export class BrowserServices {
  private readonly endpoints = new Map<string, Route>();
  private readonly closing = new AbortController();
  private remaining = 32;
  private pending = 0;

  constructor(revision: string, entry: string, scope?: ServiceScope) {
    const config = process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
    if (!config) return;
    try {
      const rules = JSON.parse(config);
      if (!Array.isArray(rules) || rules.length > 64) throw new Error('Expected at most 64 browser routes');
      for (const rule of rules) {
        if (rule.revision !== revision || rule.entry !== entry) continue;
        let grant: Route['grant'];
        if (rule.bearer !== undefined) {
          grant = BrowserServices.resolveBearer(rule.bearer, scope);
          if (!grant) continue;
        }
        this.addRoute(rule.url, rule.route, grant);
      }
    } catch {
      throw new Error('Invalid browser service policy');
    }
  }

  private addRoute(url: string, route: unknown, grant: Route['grant']) {
    const endpoint = new URL(url);
    const local = endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname);
    if (
      (!local && endpoint.protocol !== 'https:') ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      !validRoute(route) ||
      this.endpoints.has(route)
    )
      throw new Error('Invalid or duplicate browser route');
    this.endpoints.set(route, { endpoint, grant });
  }

  private static resolveBearer(bearer: { sessionId: string; owner: string; name: string; expiresAt: string }, scope?: ServiceScope) {
    const { sessionId, owner, name, expiresAt } = bearer;
    if (!scope) return;
    if (scope.sessionId !== sessionId || scope.owner !== owner) return;
    if (
      !sessionId ||
      !owner ||
      typeof name !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,47}$/.test(name) ||
      typeof expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(expiresAt))
    )
      throw new Error('Invalid bearer grant');
    const expires = Date.parse(expiresAt);
    if (expires > Date.now()) return { variable: 'GAIA_CODE_BROWSER_TOKEN_' + name, expires };
  }

  get routes() {
    return [...this.endpoints.keys()];
  }

  close() {
    this.closing.abort();
    this.endpoints.clear();
  }

  async read(route: unknown) {
    const service = typeof route === 'string' && this.endpoints.get(route);
    requireCode(
      service && this.remaining > 0 && this.pending < 4 && !this.closing.signal.aborted,
      'Browser service unavailable',
      403,
    );
    this.remaining--;
    this.pending++;
    const cancel = new AbortController();
    try {
      const { endpoint, grant } = service;
      const headers: Record<string, string> = { accept: 'application/json' };
      const token = grant ? process.env[grant.variable] : undefined;
      if (grant) {
        requireCode(
          grant.expires > Date.now() && token && /^[A-Za-z0-9._~+/-]{16,4096}={0,2}$/.test(token),
          'Browser service unavailable',
          403,
        );
        headers.authorization = 'Bearer ' + token;
      }
      const response = await fetch(endpoint, {
        method: 'GET',
        headers,
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.any([cancel.signal, this.closing.signal, AbortSignal.timeout(4000)]),
      });
      requireCode(
        response.ok &&
          response.body &&
          /^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? ''),
        'Expected JSON',
      );
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        requireCode(size <= 128 * 1024, 'Browser service response too large');
        chunks.push(chunk);
      }
      const json = Buffer.concat(chunks).toString('utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(json);
      } catch {
        // Never let a parser diagnostic include part of an upstream response.
        throw new Error('Invalid browser service response');
      }
      // An authenticated route must return only data safe for the guest.
      if (grant) {
        requireCode(
          grant.expires > Date.now() &&
            process.env[grant.variable] === token &&
            !json.includes(token!) &&
            !JSON.stringify(parsed).includes(token!),
          'Browser service unavailable',
          403,
        );
      }
      return { json };
    } finally {
      cancel.abort();
      this.pending--;
    }
  }
}
