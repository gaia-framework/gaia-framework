import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extensionAccess } from '../../native/extensions.mts';

const program = fileURLToPath(new URL('../../native/host.mjs', import.meta.url));
const extensionId = 'a'.repeat(32);
const chatExtensionId = 'b'.repeat(32);
const storeId = 'gdmfihlgaffpcdicfglppceflbikpmhg';
const origin = 'https://example.org';

type Request = {
  id: string;
  sequence: number;
  end: boolean;
  origin?: string;
  listen?: boolean;
  pending?: string;
  reply?: { id: string };
  result?: unknown;
  failed?: string;
  denied?: boolean;
};
type Message = { lookup?: { id: string }; waiting?: string; cancel?: string };
type Listener = (message: Message, send: (packet: object) => void) => void;

function message(value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(bytes.length);
  return Buffer.concat([size, bytes]);
}

// Drive Chrome's length-prefixed protocol against a disposable loopback server.
// Never register a browser extension or use a real desktop key.
async function runHost(
  t: import('node:test').TestContext,
  answer: (request: Request, sequence: number) => number | object,
  reply?: object | null,
  onMessage?: Listener,
  { caller = extensionId, config }: { caller?: string; config?: object } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-host-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = join(directory, 'key');
  const key = randomBytes(32);
  await writeFile(keyFile, key, { mode: 0o600 });
  const sign = (direction: string, value: string) =>
    createHmac('sha256', key)
      .update(direction + '/fixture/' + value)
      .digest('hex');
  const requests: Request[] = [];
  const server = createServer(async (request, response) => {
    let data = '';
    for await (const chunk of request) data += chunk;
    const packet = JSON.parse(data);
    assert.equal(packet.signature, sign('request', packet.body));
    const input = JSON.parse(packet.body);
    requests.push(input);
    const result = answer(input, requests.length);
    if (typeof result === 'number') {
      response.writeHead(result);
      response.end();
      return;
    }
    const body = JSON.stringify({ id: input.id, sequence: input.sequence, ...result });
    response.end(JSON.stringify({ body, signature: sign('response', body) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const socket = server.address();
  assert.ok(socket && typeof socket !== 'string');
  const endpoint = 'http://127.0.0.1:' + socket.port + '/code/browser-bridge';
  const file = join(directory, 'bridge.json');
  await writeFile(
    file,
    JSON.stringify({
      host: 'fixture',
      endpoint,
      keyFile,
      origins: [origin],
      extensionId,
      ...(onMessage && { chatExtensionId: extensionId, allowTaskRequests: true, allowSelectedHttps: true }),
      ...config,
    }),
  );
  const child = spawn(process.execPath, [program, file, 'chrome-extension://' + caller + '/'], {
    windowsHide: true,
    timeout: 8000,
  });
  const closed = once(child, 'close');
  const chunks: Buffer[] = [];
  if (onMessage) {
    let buffer = Buffer.alloc(0);
    child.stdout.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32LE(0);
        if (buffer.length < length + 4) return;
        const output = JSON.parse(buffer.subarray(4, 4 + length).toString());
        buffer = buffer.subarray(length + 4);
        if (output.lookup?.id === 'done') child.stdin.end();
        else onMessage(output, (value) => child.stdin.write(message(value)));
      }
    });
    child.stdin.write(message({ listen: true }));
  } else {
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    // A null reply simulates Chrome closing the port after the host connects.
    if (reply === null) child.stdout.once('data', () => child.stdin.end());
    child.stdin.write(message({ origin }));
  }
  if (reply) child.stdin.write(message(reply));
  const [code, signal] = await closed;
  assert.equal(signal, null);
  return { code, requests, output: Buffer.concat(chunks) };
}

test('registration keeps the two unpacked roles and adds only the opted-in Store origin', () => {
  const config = { extensionId, chatExtensionId, allowTaskRequests: true };
  const toolbar = ['chrome-extension://' + extensionId + '/', 'toolbar'];
  const chat = ['chrome-extension://' + chatExtensionId + '/', 'chat'];
  const store = ['chrome-extension://' + storeId + '/', 'chat'];
  assert.deepEqual([...extensionAccess(config)], [toolbar, chat]);
  assert.deepEqual([...extensionAccess({ ...config, allowStoreExtension: 'true' })], [toolbar, chat]);
  assert.deepEqual([...extensionAccess({ ...config, allowStoreExtension: true })], [toolbar, chat, store]);
  assert.throws(() => extensionAccess({ ...config, extensionId: [extensionId] }), /extension ID/);
  assert.throws(() => extensionAccess({ ...config, chatExtensionId: storeId + '/' }), /extension ID/);
});

test('an existing Store chat ID works alongside an unpacked toolbar without a second opt-in', async (t) => {
  const config = { extensionId, chatExtensionId: storeId, allowTaskRequests: true };
  const toolbar = ['chrome-extension://' + extensionId + '/', 'toolbar'];
  const chat = ['chrome-extension://' + storeId + '/', 'chat'];
  assert.deepEqual([...extensionAccess(config)], [toolbar, chat]);
  assert.deepEqual([...extensionAccess({ ...config, allowTaskRequests: false })], [toolbar]);

  const { code, requests } = await runHost(
    t,
    () => directory('done'),
    undefined,
    () => assert.fail(),
    {
      caller: storeId,
      config,
    },
  );
  assert.equal(code, 0);
  assert.equal(requests[0].listen, true);
});

test('a Store-only installation deduplicates roles and respects the separate task grant', () => {
  const config = { extensionId: storeId, chatExtensionId: storeId };
  const caller = 'chrome-extension://' + storeId + '/';
  assert.deepEqual([...extensionAccess(config)], [[caller, 'toolbar']]);
  assert.deepEqual([...extensionAccess({ ...config, allowTaskRequests: true })], [[caller, 'chat']]);
});

test('the native host checks Store opt-in, site and listener permissions independently', async (t) => {
  const caller = storeId;
  const stop = () => ({ stop: true });
  const denied = await runHost(t, stop, undefined, undefined, { caller });
  assert.equal(denied.code, 1);
  assert.equal(denied.requests.length, 0);

  const config = { allowStoreExtension: true, allowTaskRequests: false, allowSelectedHttps: false };
  const manual = await runHost(t, stop, undefined, undefined, { caller, config });
  assert.equal(manual.code, 0);
  assert.equal(manual.requests[0].origin, origin);
  const blocked = await runHost(t, stop, undefined, undefined, {
    caller,
    config: { ...config, origins: ['https://elsewhere.example.org'] },
  });
  assert.equal(blocked.requests.length, 0);

  const done = () => directory('done');
  const off = await runHost(t, done, undefined, () => assert.fail(), { caller, config });
  assert.equal(off.requests.length, 0);
  const on = await runHost(t, done, undefined, () => assert.fail(), {
    caller,
    config: { ...config, chatExtensionId, allowTaskRequests: true },
  });
  assert.equal(on.code, 0);
  assert.equal(on.requests[0].listen, true);
});

test('an authenticated conflict on initial registration retries the identical packet', async (t) => {
  const { code, requests } = await runHost(t, (_, index) => (index === 1 ? 409 : { stop: true }));
  assert.equal(code, 0);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});

test('a signed stop retires the share without a second close request', async (t) => {
  const command = { id: 'read', input: { op: 'read' } };
  const { code, requests, output } = await runHost(
    t,
    (_, index) => {
      if (index === 1) return { command };
      if (index === 2) return { stop: true };
      return 409;
    },
    { id: command.id, frame: { page: 'Example' } },
  );
  assert.equal(code, 0);
  assert.deepEqual(
    requests.map((packet) => packet.end),
    [false, false],
  );
  assert.equal(requests[1].reply?.id, command.id);
  assert.deepEqual(
    output,
    Buffer.concat([message({ connected: true }), message(command), message({ stopped: true })]),
  );
});

test('a local port close sends one explicit end for the active share', async (t) => {
  const { code, requests } = await runHost(
    t,
    (packet) => (packet.end ? { stop: true } : { command: { id: 'read', input: { op: 'read' } } }),
    null,
  );
  assert.equal(code, 0);
  assert.deepEqual(
    requests.map((packet) => packet.end),
    [false, true],
  );
  assert.equal(requests[1].id, requests[0].id);
  assert.equal(requests[1].sequence, 2);
  assert.equal(requests[1].reply, undefined);
});

function directory(id: string) {
  return { lookup: { id, selector: { list: true }, origins: [origin], allowSelectedHttps: true } };
}

test('a confirmed directory request continues without repeating the lookup', async (t) => {
  const items = [{ id: 'tab', site: origin, title: 'Example' }];
  const { code, requests } = await runHost(
    t,
    (packet) => {
      if (packet.sequence === 1) return directory('first');
      if (packet.pending === 'first') return { waiting: 'first' };
      return directory('done');
    },
    undefined,
    (output, send) => {
      if (output.lookup) send({ id: output.lookup.id, pending: true });
      if (output.waiting) send({ id: output.waiting, items });
    },
  );
  assert.equal(code, 0);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].result, { id: 'first', items });
});

test('an approval wait sends fresh signed heartbeats and delivers one explicit decision', async (t) => {
  let ticks = 0;
  const { code, requests } = await runHost(
    t,
    (packet) => {
      if (packet.sequence === 1) return directory('first');
      if (packet.pending === 'first') return { waiting: 'first' };
      return directory('done');
    },
    undefined,
    (output, send) => {
      if (output.lookup) send({ id: output.lookup.id, pending: true });
      if (output.waiting === 'first' && ++ticks === 2) send({ id: 'first', failed: true, denied: true });
    },
  );
  assert.equal(code, 0);
  assert.equal(ticks, 2);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(({ listen }) => listen));
  assert.equal(requests[3].failed, 'first');
  assert.equal(requests[3].denied, true);
});

test('a cancelled approval ignores a late result before a new directory request', async (t) => {
  let cancelled = false;
  const { code, requests } = await runHost(
    t,
    (packet) => {
      if (packet.sequence === 1) return directory('first');
      if (packet.pending === 'first') return {};
      if (packet.sequence === 3) return directory('second');
      return directory('done');
    },
    undefined,
    (output, send) => {
      if (output.lookup?.id === 'first') send({ id: 'first', pending: true });
      if (output.cancel === 'first') {
        cancelled = true;
        send({ id: 'first', items: [{ site: origin, title: 'Late' }] });
      }
      if (output.lookup?.id === 'second') send({ id: 'second', items: [] });
    },
  );
  assert.equal(code, 0);
  assert.equal(cancelled, true);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].result, { id: 'second', items: [] });
});

test('a permission failure is never retried', async (t) => {
  const { code, requests } = await runHost(t, () => 403);
  assert.equal(code, 1);
  assert.equal(requests.length, 1);
});

test('a conflict after a click never causes a duplicate delivery or reply', async (t) => {
  const command = { id: 'first', input: { op: 'click', x: 40, y: 10 } };
  const { code, requests } = await runHost(
    t,
    (input) => {
      if (input.end) return { stop: true };
      if (input.sequence === 1) return { command };
      return 409;
    },
    { id: command.id, frame: { page: 'Updated' } },
  );
  assert.equal(code, 1);
  assert.deepEqual(
    requests.map(({ sequence }) => sequence),
    [1, 2, 3],
  );
  assert.equal(requests.filter(({ reply }) => reply).length, 1);
  assert.equal(requests[2].end, true);
});
