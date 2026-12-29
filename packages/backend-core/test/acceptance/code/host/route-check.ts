// Probe only anonymous routes. Never read browser state, fetch response bodies or follow redirects.
import { request, type RequestOptions } from 'node:https';

export type RouteTransport = Pick<RequestOptions, 'ca' | 'lookup'>;

function parseEndpoint(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Use HTTPS URLs without credentials, queries or fragments.');
  }
  return url;
}

function probe(url: URL, origin: string, { ca, lookup }: RouteTransport) {
  return new Promise<{ statusCode?: number; cors: boolean }>((resolve, reject) => {
    const req = request(
      url,
      {
        ca,
        lookup,
        agent: false,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        headers: { origin },
        signal: AbortSignal.timeout(15000),
      },
      (response) => {
        const { statusCode, headers } = response;
        response.destroy();
        const cors =
          url.origin === origin ||
          (headers['access-control-allow-origin'] === origin &&
            headers['access-control-allow-credentials'] === 'true');
        resolve({ statusCode, cors });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

export async function checkRoutes(api: string, frontend: string, transport: RouteTransport = {}) {
  const base = parseEndpoint(api);
  const web = parseEndpoint(frontend);
  if (web.pathname !== '/') throw new Error('Provide just the frontend origin.');
  const path = base.pathname;
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end--;
  const prefix = path.slice(0, end);
  const failures = [];
  for (const route of ['/auth/verify', '/code/capabilities']) {
    const url = new URL(base);
    url.pathname = prefix + route;
    const { statusCode, cors } = await probe(url, web.origin, transport);
    console.log(route, statusCode, cors ? 'origin accepted' : 'credentialed origin missing');
    if (statusCode !== 401) failures.push(route + ' expected HTTP 401, received ' + statusCode);
    if (!cors) failures.push(route + ' needs credentialed CORS for the specified origin');
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

if (import.meta.main) {
  try {
    const [api, frontend] = process.argv.slice(2);
    if (!api || !frontend) throw new Error('Provide the API URL and frontend origin.');
    await checkRoutes(api, frontend);
    console.log('PASS anonymous route checks. Authenticated MFA and pairing still need testing.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
