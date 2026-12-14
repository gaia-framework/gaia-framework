import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import WebSocket, { WebSocketServer } from 'ws';
import { voiceConnectionObserver, type VoiceMetrics } from '../../../core/application/services/voice/session/VoiceConnectionDiagnostics.js';
import type { LatencyLogger } from '../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { MediaAdmissionSchema, VoiceMediaWorkerSession, type MediaAdmission, type MediaProviderFactory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerSession.js';

interface Channels {
  control?: WebSocket;
  audio?: WebSocket;
  session?: VoiceMediaWorkerSession;
  starting: boolean;
  deadline: ReturnType<typeof setTimeout>;
}

/** Thin authenticated direct-channel host, composed without API listeners, schedulers or Run workers. */
export async function startVoiceMediaHost(options: {
  logger?: LatencyLogger;
  metrics?: VoiceMetrics;
  sharedSecret: string;
  maxSessions: number;
  port?: number;
  host?: string;
  provider: MediaProviderFactory;
  authorize: (admission: MediaAdmission) => Promise<boolean>;
  retired?: (admission: MediaAdmission) => Promise<void>;
  failed?: (code: string) => void;
}): Promise<{ endpoint: string; drain(): void; stop(): Promise<void> }> {
  if (options.sharedSecret.length < 32)
    throw new Error('Voice worker authentication secret is too short');

  let draining = false;
  let finalizationFailures = 0;
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();

  const authorized = (bearer: string) => {
    const actual = Buffer.from(bearer);
    const expected = Buffer.from(`Bearer ${options.sharedSecret}`);

    return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected);
  };

  const channels = new Map<string, Channels>();
  const pending = new Set<Promise<unknown>>();

  const track = (operation: Promise<unknown>) => {
    pending.add(operation);
    void operation.finally(() => pending.delete(operation)).catch(() => undefined);
  };
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/control/drain') {
      if (!authorized(request.headers.authorization ?? '')) {
        response.writeHead(401).end();

        return;
      }

      draining = true;
      response.writeHead(202).end();

      return;
    }
    if (request.method !== 'GET') {
      response.writeHead(405).end();

      return;
    }
    if (request.url === '/health/live') {
      response.writeHead(200).end();

      return;
    }

    const ready = !draining && channels.size < options.maxSessions;

    if (request.url === '/health/ready') {
      response.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        ready,
        draining,
        status: draining ? 'draining' : ready ? 'ready' : 'capacity_exhausted',
        active: channels.size,
        capacity: options.maxSessions
      }));

      return;
    }
    if (request.url === '/metrics') {
      const memory = process.memoryUsage();
      response.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
      response.end(`gaia_voice_media_sessions ${channels.size}\ngaia_voice_media_capacity ${options.maxSessions}\ngaia_voice_media_draining ${Number(draining)}\n`
        + `gaia_voice_media_rss_bytes ${memory.rss}\ngaia_voice_media_heap_bytes ${memory.heapUsed}\n`
        + `gaia_voice_media_event_loop_p95_seconds ${loopDelay.percentile(95) / 1e9}\ngaia_voice_media_finalization_failures_total ${finalizationFailures}\n`);

      return;
    }

    response.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 262144, perMessageDeflate: false });
  server.on('upgrade', (request, socket, head) => {
    if (!authorized(request.headers.authorization ?? '')) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');

      return;
    }
    if (draining) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');

      return;
    }

    const match = /^\/voice-media\/v1\/([a-f0-9-]{36})\/(control|audio)$/.exec(request.url ?? '');

    if (!match) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');

      return;
    }

    const id = match[1];
    const lane = match[2] === 'control' ? 'control' : 'audio';

    if (!channels.has(id) && channels.size >= options.maxSessions) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');

      return;
    }
    if (channels.get(id)?.[lane]) {
      socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');

      return;
    }

    sockets.handleUpgrade(request, socket, head, connection => {
      const entry = channels.get(id) ?? { starting: false, deadline: setTimeout(() => retire(id), 30000) };
      entry[lane] = connection;
      channels.set(id, entry);
      connection.on('error', () => retire(id));
      connection.on('close', () => retire(id));
      connection.on('message', (data, binary) => {
        if (lane === 'audio') {
          try {
            if (!binary || !entry.session)
              throw new Error('Audio before media admission');

            entry.session.receiveAudio(Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data);
          } catch {
            retire(id);
          }
        } else {
          if (binary) {
            retire(id);

            return;
          }

          track(receiveControl(id, entry, data.toString()).catch(() => retire(id)));
        }
      });
    });
  });

  function retire(id: string): void {
    const entry = channels.get(id);

    if (!entry)
      return;

    if (entry.session) {
      void entry.session.close();

      return;
    }

    channels.delete(id);
    clearTimeout(entry.deadline);
    entry.control?.terminate();
    entry.audio?.terminate();
  }

  async function receiveControl(id: string, entry: Channels, text: string): Promise<void> {
    const value: unknown = JSON.parse(text);

    if (entry.session) {
      entry.session.receiveControl(value);

      return;
    }

    if (entry.starting || !entry.control || !entry.audio)
      throw new Error('Media channels are not ready');

    entry.starting = true;
    const admission: MediaAdmission = { ...MediaAdmissionSchema.parse(value), channelId: id };

    if (!await options.authorize(admission))
      throw new Error('Media generation is not authorized');
    if (draining || channels.get(id) !== entry || entry.control.readyState !== 1 || entry.audio.readyState !== 1) {
      await options.retired?.(admission);

      return;
    }

    const observe = voiceConnectionObserver(options.logger, admission, options.metrics);
    const session = new VoiceMediaWorkerSession(admission, entry.control, entry.audio, options.authorize, () => {
      clearTimeout(entry.deadline);
      channels.delete(id);
      if (options.retired)
        track(options.retired(admission).catch(() => options.failed?.('voice_media_retirement_deferred')));
    }, code => {
      finalizationFailures++;
      options.failed?.(code);
    }, observe);
    entry.session = session;
    clearTimeout(entry.deadline);

    await session.start(options.provider);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve);
  });

  const address = server.address();

  if (!address || typeof address === 'string')
    throw new Error('Voice media listener failed');

  return {
    endpoint: `ws://${options.host ?? '127.0.0.1'}:${address.port}`,
    drain: () => { draining = true; },
    stop: async () => {
      draining = true;
      loopDelay.disable();

      await Promise.allSettled([...channels.values()].map(entry => entry.session?.close() ?? Promise.resolve()));

      // Startup may still be releasing a provider, and retirement may still be writing its lease.
      while (pending.size)
        await Promise.allSettled([...pending]);

      for (const entry of channels.values()) {
        clearTimeout(entry.deadline);
        entry.audio?.terminate();
        entry.control?.terminate();
      }

      channels.clear();

      for (const socket of sockets.clients)
        socket.terminate();

      await new Promise<void>(resolve => sockets.close(() => resolve()));
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}
