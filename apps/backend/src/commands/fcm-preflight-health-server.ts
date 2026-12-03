import { createServer, type Server } from 'node:http';

export const FCM_PREFLIGHT_HEALTH_FLAG = '--serve-health';

const DEFAULT_PORT = 3001;
const PROBE_PATHS = new Set(['/health', '/health/ready']);
const APP_SERVICE_WARMUP_PATH = /^\/robots\d+\.txt$/;

export function shouldServeFcmPreflightHealth(args: readonly string[]): boolean {
  if (args.length === 0) {
    return false;
  }

  if (args.length === 1 && args[0] === FCM_PREFLIGHT_HEALTH_FLAG) {
    return true;
  }

  throw new Error(`This command accepts only ${FCM_PREFLIGHT_HEALTH_FLAG}.`);
}

export function resolveFcmPreflightHealthPort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_PORT;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  return port;
}

export async function startFcmPreflightHealthServer(port: number): Promise<Server> {
  const server = createServer((request, response) => {
    const method = request.method ?? 'GET';
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const isProbeRequest = (method === 'GET' || method === 'HEAD') && PROBE_PATHS.has(path);
    const isWarmupRequest = method === 'GET' && APP_SERVICE_WARMUP_PATH.test(path);

    response.statusCode = 503;
    if (isProbeRequest) {
      response.statusCode = 200;
    } else if (isWarmupRequest) {
      response.statusCode = 404;
    }
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(method === 'HEAD' ? undefined : isProbeRequest ? 'OK' : 'FCM preflight mode');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });

  return server;
}
