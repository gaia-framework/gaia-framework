import { requireCode } from './Guard.js';

// Only operators choose a URL. A project can request one named route, but
// cannot provide headers, redirect the request, or append query parameters.
export class BrowserServices {
  private readonly endpoints = new Map<string, URL>();
  private readonly closing = new AbortController();
  private remaining = 32;
  private pending = 0;

  constructor(revision: string, entry: string) {
    const config = process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
    if (!config) return;
    try {
      const rules = JSON.parse(config);
      if (!Array.isArray(rules) || rules.length > 64) throw Error();
      for (const rule of rules) {
        if (rule.revision !== revision || rule.entry !== entry) continue;
        const endpoint = new URL(rule.url);
        const local = endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname);
        if (
          (!local && endpoint.protocol !== 'https:') ||
          endpoint.username ||
          endpoint.password ||
          endpoint.search ||
          endpoint.hash ||
          typeof rule.route !== 'string' ||
          !/^\/api\/[\w-]+(?:\/[\w-]+)*$/.test(rule.route) ||
          rule.route.length > 256 ||
          this.endpoints.has(rule.route)
        )
          throw Error();
        this.endpoints.set(rule.route, endpoint);
      }
    } catch {
      throw Error('Invalid browser service policy');
    }
  }

  get routes() {
    return [...this.endpoints.keys()];
  }

  close() {
    this.closing.abort();
  }

  async read(route: unknown) {
    const endpoint = typeof route === 'string' && this.endpoints.get(route);
    requireCode(
      endpoint && this.remaining > 0 && this.pending < 4 && !this.closing.signal.aborted,
      'Browser service unavailable',
      403,
    );
    this.remaining--;
    this.pending++;
    const cancel = new AbortController();
    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers: { accept: 'application/json' },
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
      JSON.parse(json);
      return { json };
    } finally {
      cancel.abort();
      this.pending--;
    }
  }
}
