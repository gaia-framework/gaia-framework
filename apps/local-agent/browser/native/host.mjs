// Native messaging host. Chrome starts one process per explicit tab share.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
const { host, endpoint, keyFile, extensionId } = config;
const url = new URL(endpoint);
if (
  !/^[a-p]{32}$/.test(extensionId) ||
  process.argv[3] !== 'chrome-extension://' + extensionId + '/' ||
  !/^[a-z0-9_-]{1,64}$/i.test(host) ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
) {
  process.exit(1);
}

const key = await readFile(keyFile);
if (key.length !== 32) process.exit(1);

function sign(direction, body) {
  return createHmac('sha256', key)
    .update(direction + '/' + host + '/' + body)
    .digest();
}

function send(value) {
  const data = Buffer.from(JSON.stringify(value));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([length, data]));
}

async function* messages() {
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

async function poll(origin, reply, end = false) {
  const body = JSON.stringify({ id, at: Date.now(), sequence: ++sequence, origin, reply, end });
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, body, signature: sign('request', body).toString('hex') }),
  });
  if (!response.ok) throw new Error('Share rejected');
  const signed = await response.json();
  if (!timingSafeEqual(sign('response', signed.body), Buffer.from(signed.signature, 'hex')))
    throw new Error('Invalid reply');
  const value = JSON.parse(signed.body);
  if (value.id !== id || value.sequence !== sequence) throw new Error('Stale reply');
  return value;
}

async function share() {
  const { origin } = (await input.next()).value;
  if (!config.origins.includes(origin) || new URL(origin).origin !== origin) return;
  let reply;
  let previous;
  try {
    while (!ended) {
      const { command, stop, controller } = await poll(origin, reply);
      if (stop) {
        send({ stopped: true });
        return;
      }
      if (sequence === 1) send({ connected: true });
      if (controller && previous !== controller) {
        send({ controller });
        previous = controller;
      }
      reply = undefined;
      if (command) {
        send(command);
        const next = await input.next();
        if (next.done || next.value.id !== command.id) break;
        reply = { id: command.id, frame: next.value.frame, rejected: next.value.rejected === true };
        if (!reply.frame && !reply.rejected) break;
      } else {
        // Keep the stream flowing so closing Chrome ends an idle bridge too.
        process.stdin.read(0);
        await pause(350);
      }
    }
  } finally {
    await poll(origin, undefined, true).catch(() => {});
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
