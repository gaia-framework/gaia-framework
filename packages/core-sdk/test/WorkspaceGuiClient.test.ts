import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiClientError } from '../src/clients/AuthClient.js';
import { WorkspaceGuiClient, type WorkspaceGuiInputRequest } from '../src/clients/WorkspaceGuiClient.js';
import type { Transport } from '../src/transport/Transport.js';

const view = { viewId: '00000000-0000-4000-8000-000000000002', generation: 3, parentRunId: 'parent' };
const input: WorkspaceGuiInputRequest = {
  ...view, expectedRevision: 4,
  operationId: '00000000-0000-4000-8000-000000000003', input: { action: 'gui_type', payload: { text: 'reviewed input' } }
};

test('uses the reviewed owner GUI endpoints and preserves exact original operation/revision/epoch and cancellation', async () => {
  const calls: Array<{ path: string; init: RequestInit; token?: string }> = [];
  const client = new WorkspaceGuiClient({
    request: async (path, init, token) => {
      calls.push({ path, init, token });
      return Response.json({ commandId: 'original', action: 'gui_type', success: true });
    }
  } satisfies Transport);
  const abort = new AbortController(), options = { signal: abort.signal, token: 'human-session-access' };
  await client.inspect('workspace/one', view, options);
  await client.control('workspace/one', { ...view, expectedRevision: 4, target: 'human' }, options);
  await client.input('workspace/one', input, options);
  const cancellation = {
    ...view, source: 'operation' as const, epoch: 2, admissionRevision: input.expectedRevision,
    cancelIfUndelivered: true as const, operationId: input.operationId, input: input.input
  };
  await client.result('workspace/one', cancellation, options);
  await client.result('workspace/one', { ...view, source: 'pending', expectedRevision: 5 }, options);
  await client.screenshot('workspace/one', { ...view, operationId: input.operationId }, options);
  const query = new URL(calls[0].path, 'https://gaia.example').searchParams;
  assert.deepEqual(Object.fromEntries(query), { viewId: view.viewId, generation: '3', parentRunId: 'parent' });
  assert.equal(calls[0].init.method, 'GET');
  assert.deepEqual(calls.slice(1).map(call => call.path), ['/gui/control', '/gui/input', '/gui/input/result', '/gui/input/result', '/gui/screenshot']
    .map(path => `/workspaces/runs/workspace%2Fone${path}`));
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), input);
  assert.deepEqual(JSON.parse(String(calls[3].init.body)), cancellation);
  assert.deepEqual(JSON.parse(String(calls[4].init.body)), { ...view, source: 'pending', expectedRevision: 5 });
  for (const call of calls) {
    assert.equal(call.init.signal, abort.signal);
    assert.equal(call.token, options.token);
    assert.equal(call.init.cache, 'no-store');
  }
});

test('projects desktop prerequisites from existing owned workspace inspection without legacy connection metadata', async () => {
  const client = new WorkspaceGuiClient({
    request: async (path, init) => {
      assert.equal(path, '/workspaces/runs/workspace');
      assert.equal(new Headers(init.headers).get('Accept'), 'application/vnd.gaia.workspace.v2+json, application/json;q=0.9');
      return Response.json({
        id: 'workspace', status: 'running', gui: false, durable: true, generation: 3,
        parentRunId: 'parent', vncHostPort: 5900, metadata: { privateCallback: 'must not escape this projection' }
      });
    }
  } satisfies Transport);
  assert.deepEqual(await client.workspace('workspace'), {
    id: 'workspace', status: 'running', gui: false, durable: true,
    generation: 3, parentRunId: 'parent'
  });
});

test('preserves unknown outcome and does not retry, resend or replace an original operation ID', async () => {
  let calls = 0;
  const client = new WorkspaceGuiClient({
    request: async (_path, init) => {
      calls++;
      assert.deepEqual(JSON.parse(String(init.body)), input);
      return Response.json({ code: 'workspace_gui_input_unresolved' }, { status: 409 });
    }
  } satisfies Transport);
  await assert.rejects(client.input('workspace', input), error => {
    assert(error instanceof ApiClientError);
    assert.equal(error.code, 'workspace_gui_input_unresolved');
    return true;
  });
  assert.equal(calls, 1);
});

test('forwards caller cancellation without a hidden replacement input', async () => {
  const abort = new AbortController();
  let calls = 0;
  const client = new WorkspaceGuiClient({
    request: async (_path, init) => {
      calls++;
      abort.abort();
      init.signal!.throwIfAborted();
      throw new Error('unreachable');
    }
  } satisfies Transport);
  await assert.rejects(client.input('workspace', input, { signal: abort.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

for (const frameRate of [30, 60] as const) {
  test(`negotiates ${frameRate} fps and drops a stream returned at a lower rate`, async () => {
    const requested = `application/vnd.gaia.vp8; fps=${frameRate}`;
    let mediaType = requested;
    let cancelled = false;
    const client = new WorkspaceGuiClient({
      request: async (_path, init) => {
        assert.equal(new Headers(init.headers).get('Accept'), requested);
        const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
        return new Response(body, { headers: { 'Content-Type': mediaType } });
      }
    } satisfies Transport);
    await (await client.video('workspace', view, { frameRate })).cancel();
    mediaType = frameRate === 60 ? 'application/vnd.gaia.vp8; fps=30' : 'application/vnd.gaia.vp8';
    cancelled = false;
    await assert.rejects(client.video('workspace', view, { frameRate }), { code: 'desktop_frame_rate_unavailable' });
    assert.equal(cancelled, true);
  });
}

test('accepts the legacy VP8 default and verifies the returned rate when requesting 12 fps', async () => {
  let mediaType = 'application/vnd.gaia.vp8';
  const cancelled: string[] = [];
  const client = new WorkspaceGuiClient({
    async request() {
      const body = new ReadableStream<Uint8Array>({ cancel() { cancelled.push(mediaType); } });
      return new Response(body, { headers: { 'Content-Type': mediaType } });
    }
  });

  for (mediaType of ['application/vnd.gaia.vp8', 'Application/Vnd.Gaia.Vp8; FPS="12"; note="test; fps=60"']) {
    await (await client.video('workspace', view)).cancel();
  }
  for (mediaType of ['application/vnd.gaia.vp8; fps=30', 'application/vnd.gaia.vp8; fps=12; fps=60']) {
    await assert.rejects(client.openVideo('workspace', view, { frameRate: 12 }), { code: 'desktop_frame_rate_unavailable' });
  }
  for (mediaType of ['application/vnd.gaia.vp8; cursor=local', 'application/vnd.gaia.vp8; cursor=unknown', 'application/vnd.gaia.vp8; cursor=local; cursor=local']) {
    await assert.rejects(client.openVideo('workspace', view), { code: 'desktop_local_cursor_unavailable' });
  }
  assert.equal(cancelled.length, 7);
});

test('requires affirmative negotiation before displaying cursor-free video', async () => {
  const type = 'application/vnd.gaia.vp8; fps=30; cursor=local';
  let responseType = type;
  let cancelled = false;
  const client = new WorkspaceGuiClient({
    request: async (_path, init) => {
      assert.equal(new Headers(init.headers).get('Accept'), type);
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'Content-Type': responseType } });
    }
  } satisfies Transport);
  await (await client.video('workspace', view, { frameRate: 30, localCursor: true })).cancel();
  cancelled = false;
  responseType = 'application/vnd.gaia.vp8; fps=30';
  await assert.rejects(client.video('workspace', view, { frameRate: 30, localCursor: true }), { code: 'desktop_local_cursor_unavailable' });
  assert.equal(cancelled, true);
});

const session = {
  type: 'session', url: 'wss://rtc.example.test', token: 'test-viewer-token', room: 'one',
  identity: 'watcher', publisherIdentity: 'source', trackName: 'desktop', frameRate: 60, localCursor: true
};

function desktopLeaseFixture() {
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { control = c; } });
  const client = new WorkspaceGuiClient({
    request: async (_path, init) => {
      assert.equal(new Headers(init.headers).get('Accept'), 'application/vnd.gaia.vp8; fps=60; cursor=local; q=1, application/vnd.gaia.livekit+ndjson');
      return new Response(stream, { headers: { 'Content-Type': 'application/vnd.gaia.livekit+ndjson' } });
    }
  });
  const write = (line: string) => control.enqueue(new TextEncoder().encode(line));

  return { control, write, stream, open: (signal?: AbortSignal) => client.openVideo('workspace', view, { frameRate: 60, localCursor: true, signal }) };
}

test('negotiates with an older HTTPS backend and validates its chosen stream parameters', async () => {
  const client = new WorkspaceGuiClient({
    async request(_path, init) {
      assert.equal(new Headers(init.headers).get('Accept'), 'application/vnd.gaia.vp8; fps=30; q=1, application/vnd.gaia.livekit+ndjson');
      return new Response(new Uint8Array([3]), { headers: { 'Content-Type': 'application/vnd.gaia.vp8; fps=30' } });
    }
  });
  const result = await client.openVideo('workspace', view, { frameRate: 30 });
  assert.equal(result.provider, 'https');
  assert.deepEqual(await new Response(result.stream).arrayBuffer(), Uint8Array.of(3).buffer);
});

test('joins split authorization records and stops the lease on stream EOF', async () => {
  const { open, write, control } = desktopLeaseFixture();
  const line = JSON.stringify(session);
  write(line.slice(0, 8));
  write(line.slice(8) + '\n{"type":"heartbeat"}\n');
  const result = await open();
  assert.equal(result.provider, 'livekit');
  assert.deepEqual(result.lease.grant, session);
  const closed = new Promise<void>(resolve => result.lease.signal.addEventListener('abort', () => resolve(), { once: true }));
  control.close();
  await closed;
});

test('missing fresh authorization disconnects a still-open desktop lease', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { open, write } = desktopLeaseFixture();
  write(JSON.stringify(session) + '\n');
  const result = await open();
  assert.equal(result.provider, 'livekit');
  t.mock.timers.tick(4000);
  assert.equal(result.lease.signal.aborted, false);
  t.mock.timers.tick(501);
  assert.equal(result.lease.signal.aborted, true);
});

test('caller cancellation and unexpected second grant close the authorization stream', async () => {
  for (const cancel of [true, false]) {
    const { open, write } = desktopLeaseFixture();
    const caller = new AbortController();
    write(JSON.stringify(session) + '\n');
    const result = await open(caller.signal);
    assert.equal(result.provider, 'livekit');
    const closed = new Promise<void>(resolve => result.lease.signal.addEventListener('abort', () => resolve(), { once: true }));
    if (cancel) caller.abort(); else write(JSON.stringify(session) + '\n');
    await closed;
  }
});

test('rejects invalid channel, room, frame rate, cursor, and oversized control data', async () => {
  for (const invalid of [{ url: 'ws://public.example.test' }, { url: 'wss://user:pass@rtc.example.test' },
  { publisherIdentity: session.identity }, { room: '' }, { frameRate: 30 }, { localCursor: false }, { trackName: 'microphone' },
  { token: 'x'.repeat(20_000) }]) {
    const { open, write } = desktopLeaseFixture();
    write(JSON.stringify({ ...session, ...invalid }) + '\n');
    await assert.rejects(open(), /Invalid desktop/);
  }
});

test('enforces the control record limit in bytes across UTF-8 chunks', async () => {
  const { open, write } = desktopLeaseFixture();
  const line = JSON.stringify({ ...session, room: '\u20ac'.repeat(6500) });
  assert.ok(line.length < 16 * 1024);
  assert.ok(new TextEncoder().encode(line).length > 16 * 1024);
  for (let offset = 0; offset < line.length; offset += 1000) write(line.slice(offset, offset + 1000));
  write('\n');
  await assert.rejects(open(), /Invalid desktop control record/);
});
