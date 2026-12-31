// Native messaging host. Each share and the opt-in request listener use distinct ports.
import type { ClientMessage, PollResult, SitePolicy } from './protocol.ts';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readBridgeKey, readBridge } from './configuration.ts';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionAccess } from './extensions.ts';

const config = await readBridge(process.argv[2]);
const { host, endpoint, keyFile } = config;
const client = extensionAccess(config).get(process.argv[3]);
const chatClient = client === 'chat';
const url = new URL(endpoint);
if (
  !client ||
  !/^[a-z0-9_-]{1,64}$/i.test(host) ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  !url.pathname.endsWith('/code/browser-bridge') ||
  !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
) {
  process.exit(1);
}

const key = await readBridgeKey(keyFile);

function sign(direction: 'request' | 'response', body: string) {
  return createHmac('sha256', key)
    .update(direction + '/' + host + '/' + body)
    .digest();
}

function send(value: unknown) {
  const data = Buffer.from(JSON.stringify(value));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([length, data]));
}

async function* messages(): AsyncGenerator<ClientMessage, void> {
  let buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (!length || length > 490000) throw new Error('Invalid packet');
      if (buffer.length < length + 4) break;
      const value = JSON.parse(buffer.subarray(4, length + 4).toString());
      buffer = buffer.subarray(length + 4);
      yield value;
    }
  }
}

const id = randomUUID();
let sequence = 0;
let ended = false;
const input = messages();
process.stdin.on('end', () => {
  ended = true;
});

// Retry only an explicitly refused initial registration. Never retry after a
// transport error, or replay a delivered command or a response to one.
async function postPacket(body: string, first: boolean) {
  const waits = first ? [250, 500, 1000, 2000] : [];
  for (const wait of [...waits, 0]) {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (response.ok) return response;
    await response.body?.cancel();
    if (!wait || response.status !== 409 || ended) break;
    await pause(wait);
    process.stdin.read(0);
    if (ended) break;
  }
  throw new Error('Share rejected');
}

async function poll(
  origin: string | undefined,
  reply: unknown,
  end = false,
  extra = {},
): Promise<PollResult> {
  const body = JSON.stringify({ id, at: Date.now(), sequence: ++sequence, origin, reply, end, ...extra });
  const response = await postPacket(
    JSON.stringify({ host, body, signature: sign('request', body).toString('hex') }),
    sequence === 1 && !end,
  );
  const signed = await response.json();
  if (!timingSafeEqual(sign('response', signed.body), Buffer.from(signed.signature, 'hex')))
    throw new Error('Invalid reply');
  const value = JSON.parse(signed.body);
  if (value.id !== id || value.sequence !== sequence) throw new Error('Stale reply');
  return value;
}

// Keep a single stdin read across heartbeat ticks. A timed-out read may
// resolve later, even after a new task has opened a different prompt.
let incoming: ReturnType<typeof input.next> | undefined;
async function readReply(request: string, timeout: number) {
  const deadline = Date.now() + timeout;
  while (!ended && Date.now() < deadline) {
    incoming ??= input.next();
    let timer;
    try {
      const tick = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deadline - Date.now());
      });
      const next = await Promise.race([incoming, tick]);
      if (!next) return;
      incoming = undefined;
      if (next.done) return;
      if (next.value.id === request) return next.value;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function decision(request: string) {
  const first = await readReply(request, 12000);
  if (first && !first.pending) return first;
  while (first?.pending && !ended) {
    const { waiting } = await poll(undefined, undefined, false, { listen: true, pending: request });
    if (waiting !== request) break;
    send({ waiting });
    const reply = await readReply(request, 1000);
    if (reply && !reply.pending) return reply;
  }
  if (!ended) send({ cancel: request });
}

// Idle connections advertise availability only. The desktop answers a
// specific, time-bounded request. A directory requires an explicit list request.
async function listen() {
  let failure;
  while (!ended) {
    const { lookup } = await poll(undefined, undefined, false, { listen: true, ...failure });
    failure = undefined;
    if (lookup) {
      // Apply the intersection of both grants before the extension reads any page.
      const allowSelectedHttps = lookup.allowSelectedHttps === true && config.allowSelectedHttps === true;
      const allowed = (value: string, policy: SitePolicy) =>
        policy.origins.includes(value) ||
        (policy.allowSelectedHttps === true && value.startsWith('https://'));
      const origins = [...new Set([...lookup.origins, ...config.origins])].filter(
        (value) => allowed(value, lookup) && allowed(value, config),
      );
      send({ lookup: { ...lookup, allowSelectedHttps, origins } });
      const reply = await decision(lookup.id);
      if (!reply) continue;
      if (lookup.selector.list && config.allowSelectedHttps === true && Array.isArray(reply.items)) {
        const items = reply.items.filter(
          ({ site }) => new URL(site).protocol === 'https:' || config.origins.includes(site),
        );
        failure = { result: { id: lookup.id, items } };
      } else if (lookup.selector.list || reply.failed) {
        failure = { failed: lookup.id, ambiguous: !!reply.ambiguous, denied: !!reply.denied };
      }
    }
    process.stdin.read(0);
    await pause(failure ? 0 : 2500);
  }
}

function allowedOrigin(origin: string) {
  const site = new URL(origin);
  if (site.origin !== origin) return false;
  const https = site.protocol === 'https:';
  if (!https && !(site.protocol === 'http:' && site.hostname === '127.0.0.1')) return false;
  if (!(https && config.allowSelectedHttps === true) && !config.origins.includes(origin)) return false;
  return true;
}

async function share() {
  const first = await input.next();
  if (first.done) return;
  const { origin, listen: listening, request } = first.value;
  if (listening) return chatClient ? listen() : undefined;
  if (!origin || (request && !chatClient)) return;
  if (!allowedOrigin(origin)) return;
  return exchange(origin, request);
}

async function commandReply(command: NonNullable<PollResult['command']>) {
  send(command);
  const next = await input.next();
  if (next.done || next.value.id !== command.id) return;
  const { frame, rejected } = next.value;
  if (!frame && rejected !== true) return;
  return { id: command.id, frame, rejected: rejected === true };
}

async function exchange(origin: string, request: ClientMessage['request']) {
  let reply;
  let previous;
  let needsEnd = false;
  try {
    while (!ended) {
      const { command, stop, controller } = await poll(
        origin,
        reply,
        false,
        sequence === 0 ? { request } : {},
      );
      // A signed stop means the server has already retired this share.
      needsEnd = !stop;
      if (stop) {
        send({ stopped: true });
        return;
      }
      if (sequence === 1) send({ connected: true });
      if (controller && previous !== controller) {
        send({ controller });
        previous = controller;
      }
      if (!command) {
        // Keep the stream flowing so closing Chrome ends an idle bridge too.
        reply = undefined;
        process.stdin.read(0);
        await pause(350);
        continue;
      }
      reply = await commandReply(command);
      if (!reply) break;
    }
  } finally {
    if (needsEnd) {
      await poll(origin, undefined, true).catch(() => {});
    }
  }
}

try {
  await share();
} catch {
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
  key.fill(0);
}
