import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@gaia-framework/config';
import { z } from 'zod';

const taskId = z.string().regex(/^[\w-]{1,128}$/);
const created = z.object({ task_id: taskId });
const status = z.object({
  id: taskId,
  state: z.enum(['created', 'queueing', 'processing', 'success', 'failed', 'canceled', 'cancelled']),
  creations: z.array(z.object({ url: z.url({ protocol: /^https$/ }) })).nullish(),
});

export class ViduRequestError extends Error {
  constructor(readonly status: number) {
    super(`Vidu returned HTTP ${status}.`);
  }
}

export function viduConnection(config: ConfigService, modality: 'videos' | 'images') {
  const path = `ai.${modality}.providers.vidu`;
  const apiKey = config.getOptionalString(`${path}.apiKey`)?.trim();
  if (!config.getOptionalBoolean(`${path}.enabled`) || !apiKey) return;

  const base = new URL(config.getOptionalString(`${path}.apiUrl`) || 'https://api.vidu.com/ent/v2');
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('Vidu requires an HTTPS API URL without credentials, query or fragment.');
  }

  base.pathname = base.pathname.replace(/\/?$/, '/');
  return { base, apiKey };
}

type Connection = NonNullable<ReturnType<typeof viduConnection>>;

async function request(connection: Connection, path: string, signal: AbortSignal, body?: object) {
  const response = await fetch(new URL(path, connection.base), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Token ${connection.apiKey}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
    signal,
    redirect: 'error',
  });

  if (response.ok) return response;
  if (response.status === 400 || response.status === 402) {
    const error = await response.json().catch(() => undefined);
    if (z.object({ message: z.literal('insufficient credits') }).safeParse(error).success) throw new ViduRequestError(402);
  }

  if (!response.bodyUsed) await response.body?.cancel();
  throw new ViduRequestError(response.status);
}

function transient(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = 'status' in error ? error.status : undefined;
  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500;

  const code = 'code' in error ? error.code : undefined;
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError' ||
    ['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(String(code)) || transient(error.cause);
}

// Only reads can be repeated. A create request may already have incurred a charge.
export async function readWithRetry<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      if (attempt >= 3 || !transient(error)) throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
    }
  }
}

export async function submitViduTask(connection: Connection, route: string, body: object, signal: AbortSignal) {
  const response = await request(connection, route, signal, body);
  return created.parse(await response.json()).task_id;
}

export async function waitForViduResult(connection: Connection, id: string, signal: AbortSignal) {
  try {
    while (true) {
      const task = await readWithRetry(async () => {
        const response = await request(connection, `tasks/${id}/creations`, signal);
        return status.parse(await response.json());
      }, signal);

      if (task.id !== id) throw new Error('Unexpected Vidu task ID.');
      if (['created', 'queueing', 'processing'].includes(task.state)) {
        await delay(5000, undefined, { signal });
        continue;
      }

      const url = task.creations?.[0]?.url;
      if (task.state !== 'success' || !url) throw new Error('Vidu did not complete the task.');
      return url;
    }
  } finally {
    if (signal.aborted) {
      await request(connection, `tasks/${id}/cancel`, AbortSignal.timeout(5000), {})
        .then(response => response.body?.cancel()).catch(() => undefined);
    }
  }
}
