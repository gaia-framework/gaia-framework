import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readNativeVoiceResultDelivery, validateResultDeliveryScope, type NativeVoiceResultDeliveryScope } from './NativeVoiceResultDelivery.ts';

interface BridgeSettings {
  sessionPath: string;
  pcmPath: string;
  resultPath: string;
  lifetimeMs?: number;
  resultDelivery?: NativeVoiceResultDeliveryScope;
}

async function readSession(path: string): Promise<Record<string, string>> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  assert(value && typeof value === 'object' && !Array.isArray(value));
  const session: Record<string, string> = {};
  for (const key of ['apiBaseUrl', 'accessToken', 'expiresAt', 'refreshToken', 'clientId', 'redirectUri', 'conversationId']) {
    if (key in value) {
      const field = (value as Record<string, unknown>)[key];
      assert(typeof field === 'string' && field.length > 0, 'Invalid private native session field');
      session[key] = field;
    }
  }

  const base = new URL(session.apiBaseUrl);
  assert(base.protocol === 'http:' && base.hostname === '127.0.0.1' && base.port && base.port !== '3001', 'Use a disposable loopback candidate');
  assert(/^\/api\/v1\/?$/.test(base.pathname) && !base.username && !base.password && !base.search && !base.hash);
  assert(session.accessToken?.length >= 8 && Number.isFinite(Date.parse(session.expiresAt)), 'A canonical PKCE session is required');
  return session;
}

function reply(response: ServerResponse, status: number, body: string | Uint8Array, type = 'application/json'): void {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  response.end(body);
}

async function receiveResult(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    size += bytes.byteLength;
    if (size > 262_144) { reply(response, 413, '{}'); return; }
    chunks.push(bytes);
  }
  const result: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert(result && typeof result === 'object' && !Array.isArray(result), 'Expected a native acceptance result object');

  try {
    await writeFile(path, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 });
    reply(response, 200, '{}');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') reply(response, 409, '{}');
    else throw error;
  }
}

/** Local adapter for the maintained native acceptance protocol. It never connects to a provider. */
export async function startNativeVoiceAcceptanceBridge(settings: BridgeSettings) {
  assert([settings.sessionPath, settings.pcmPath, settings.resultPath].every(isAbsolute), 'Use explicit private absolute paths');
  const session = await readSession(settings.sessionPath);
  if (settings.resultDelivery) {
    validateResultDeliveryScope(settings.resultDelivery);
    assert.equal(session.conversationId, settings.resultDelivery.conversationId, 'Pin the exact native acceptance conversation');
  }
  const pcm = await readFile(settings.pcmPath);
  assert(pcm.byteLength > 0 && pcm.byteLength <= 30 * 48_000 && pcm.byteLength % 2 === 0 && pcm.some(byte => byte !== 0), 'Supply at most 30 seconds of 24kHz mono PCM16LE');
  const lifetimeMs = settings.lifetimeMs ?? 15 * 60_000;
  assert(Number.isSafeInteger(lifetimeMs) && lifetimeMs > 0 && lifetimeMs <= 15 * 60_000);
  let base = '';

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.socket.remoteAddress !== '127.0.0.1' || request.headers.host !== new URL(base).host) {
      reply(response, 403, '{}');
    } else if (request.method === 'GET' && request.url === '/session') {
      reply(response, 200, JSON.stringify(session));
    } else if (request.method === 'GET' && request.url === '/pcm') {
      reply(response, 200, pcm, 'application/octet-stream');
    } else if (request.method === 'GET' && request.url?.startsWith('/result-delivery?') && settings.resultDelivery) {
      const result = readNativeVoiceResultDelivery(settings.resultDelivery, new URL(request.url, base));
      reply(response, result.status, JSON.stringify(result.body));
    } else if (request.method === 'POST' && request.url === '/result') {
      await receiveResult(request, response, settings.resultPath);
    } else {
      reply(response, 404, '{}');
    }
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) reply(response, 400, '{}');
      else response.destroy();
    });
  });
  const closed = new Promise<void>(done => server.once('close', () => done()));
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  const timer = setTimeout(() => { void close(); }, lifetimeMs);

  async function close(): Promise<void> {
    clearTimeout(timer);
    server.closeIdleConnections();
    await new Promise<void>(done => server.close(() => done()));
  }

  return { base, close, closed };
}

async function run(): Promise<void> {
  const sessionPath = process.env.GAIA_NATIVE_VOICE_SESSION;
  const pcmPath = process.env.GAIA_NATIVE_VOICE_PCM;
  assert(sessionPath && pcmPath, 'Explicit private native PKCE session and synthetic PCM paths required');
  const directory = await mkdtemp(join(tmpdir(), 'gaia-native-voice-bridge-'));
  const resultPath = join(directory, 'result.json');
  const databasePath = process.env.GAIA_NATIVE_VOICE_DATABASE;
  const userId = process.env.GAIA_NATIVE_VOICE_USER;
  const conversationId = process.env.GAIA_NATIVE_VOICE_CONVERSATION;
  assert([databasePath, userId, conversationId].every(Boolean) || [databasePath, userId, conversationId].every(value => !value),
    'Configure the complete private result-delivery scope or omit it');
  const resultDelivery = databasePath && userId && conversationId ? { databasePath, userId, conversationId } : undefined;
  const bridge = await startNativeVoiceAcceptanceBridge({ sessionPath, pcmPath, resultPath, resultDelivery });
  await writeFile(join(directory, 'metadata.json'), JSON.stringify({ base: bridge.base, resultPath,
    evidence: 'native acceptance bridge only; no provider connection or audio started' }, null, 2), { mode: 0o600 });
  console.info(`Native voice acceptance bridge: ${bridge.base}\nPrivate evidence: ${directory}`);
  const stop = () => { process.stdin.pause(); void bridge.close(); };
  process.stdin.once('data', stop);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdin.resume();
  await bridge.closed;
  process.stdin.pause();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await run();
