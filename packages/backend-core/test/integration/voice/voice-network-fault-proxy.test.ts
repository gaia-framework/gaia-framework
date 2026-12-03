import assert from 'node:assert/strict';
import {
  Agent,
  createServer,
  request,
  type Server
} from 'node:http';
import { once } from 'node:events';
import { type AddressInfo } from 'node:net';
import { it as test } from 'mocha';
import WebSocket, { WebSocketServer } from 'ws';
import { voiceNetworkFaultProxy } from '../../acceptance/voice/support/voice-network-fault-proxy.ts';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function exchange(base: string, agent: Agent, method = 'GET', body = '') {
  return new Promise<{ connection: string | undefined; body: string }>((resolve, reject) => {
    const call = request(base + '/api/v1/test', {
      method,
      agent,
      headers: { authorization: 'Bearer disposable-test-fixture', 'content-type': 'application/json' },
    }, response => {
      let text = '';

      response.setEncoding('utf8');
      response.on('data', part => {
        text += part;
      });
      response.on('end', () => resolve({ connection: response.headers.connection, body: text }));
      response.on('error', reject);
    });

    call.on('error', reject);
    call.end(body);
  });
}

test('fault proxy keeps HTTP exchanges fresh without retrying or changing requests', async () => {
  const observed: {
    port: number | undefined;
    method: string | undefined;
    auth: string | undefined;
    body: string
  }[] = [];
  const target = createServer(async (incoming, outgoing) => {
    let body = '';

    for await (const part of incoming) body += part;

    observed.push({
      port: incoming.socket.remotePort,
      method: incoming.method,
      auth: incoming.headers.authorization,
      body
    });
    outgoing.setHeader('content-type', 'application/json');
    outgoing.end(JSON.stringify({ received: observed.length }));
  });
  const base = await listen(target);
  const proxy = await voiceNetworkFaultProxy(base);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });

  try {
    const first = await exchange(proxy.base, agent);
    const second = await exchange(proxy.base, agent, 'POST', '{"approval":"fixture"}');

    assert.equal(first.connection, 'close');
    assert.equal(second.connection, 'close');
    assert.equal(first.body, '{"received":1}');
    assert.equal(second.body, '{"received":2}');
    assert.equal(observed.length, 2, 'Never repeat an uncertain write');
    assert.notEqual(observed[0].port, observed[1].port, 'No pooled upstream connection');
    assert.equal(observed[0].method, 'GET');
    assert.equal(observed[1].method, 'POST');
    assert.equal(observed[1].auth, 'Bearer disposable-test-fixture');
    assert.equal(observed[1].body, '{"approval":"fixture"}');
  } finally {
    agent.destroy();
    await proxy.close();
    await close(target);
  }
});

test('fresh HTTP forwarding preserves authenticated WebSocket messages and intentional disconnect', async () => {
  let upstreamAuth: string | undefined;
  const target = createServer();
  const rooms = new WebSocketServer({ server: target });

  rooms.on('connection', (socket, incoming) => {
    upstreamAuth = incoming.headers.authorization;
    socket.on('message', (data, binary) => socket.send(data, { binary }));
  });

  const base = await listen(target);
  const proxy = await voiceNetworkFaultProxy(base);
  const client = new WebSocket(proxy.base.replace('http:', 'ws:') + '/live', {
    headers: { authorization: 'Bearer disposable-test-fixture' }, handshakeTimeout: 2_000,
  });

  try {
    await once(client, 'open');

    const echoed = once(client, 'message');

    client.send('{"type":"fixture.echo","payload":{"sequence":1}}');

    const [data] = await echoed;

    assert.equal(data.toString(), '{"type":"fixture.echo","payload":{"sequence":1}}');
    assert.equal(upstreamAuth, 'Bearer disposable-test-fixture');
    assert.equal(proxy.evidence.connections, 1);

    const ended = once(client, 'close');
    const response = await fetch(proxy.controlUrl, { method: 'POST', signal: AbortSignal.timeout(2_000) });

    assert.equal(response.status, 204);

    await ended;

    assert.equal(client.readyState, WebSocket.CLOSED);
  } finally {
    client.terminate();
    await proxy.close();
    await new Promise<void>(resolve => rooms.close(() => resolve()));
    await close(target);
  }
});

test('audio observation measures upstream bursts without changing audio messages', async () => {
  const frames = [1, 2].map(sequence => JSON.stringify({
    type: 'voice.audio.delta',
    sequence,
    payload: { audio: Buffer.alloc(4800, sequence).toString('base64'), sampleRate: 24000 },
  }));
  const target = createServer();
  const rooms = new WebSocketServer({ server: target });

  rooms.on('connection', socket => socket.on('message', () => frames.forEach(frame => socket.send(frame))));

  const base = await listen(target);
  const proxy = await voiceNetworkFaultProxy(base);
  const client = new WebSocket(proxy.base.replace('http:', 'ws:') + '/live', {
    headers: { authorization: 'Bearer disposable-test-fixture' }, handshakeTimeout: 2_000,
  });

  try {
    await once(client, 'open');

    const received = new Promise<string[]>((resolve, reject) => {
      const values: string[] = [];

      client.on('error', reject);
      client.on('message', data => {
        values.push(data.toString());

        if (values.length === frames.length)
          resolve(values);
      });
    });

    client.send('{"type":"fixture.begin"}');

    assert.deepEqual(await received, frames, 'Forward provider audio and sequence unchanged');

    const delivery = proxy.evidence.outputDelivery?.[0];

    assert.equal(delivery?.frames, 2);
    assert.equal(delivery?.maxFrameSamples, 2400);
    assert.equal(delivery?.max100msSamples, 4800);
    assert.equal(JSON.stringify(proxy.evidence).includes(JSON.parse(frames[0]).payload.audio), false,
      'Observation retains counts and times, never sample payloads');
  } finally {
    client.terminate();
    await proxy.close();
    await new Promise<void>(resolve => rooms.close(() => resolve()));
    await close(target);
  }
});

test('PCM timing observation separates declared capture spacing from arrivals without retaining audio', async () => {
  const frames = Array.from({ length: 20 }, (_, sequence) => {
    const frame = Buffer.alloc(1952);

    frame.writeUInt32LE(0x56494147, 0);
    frame[4] = 1;
    frame.writeUInt16LE(32, 6);
    frame.writeUInt32LE(sequence, 8);
    frame.writeDoubleLE(sequence * 960, 12);
    frame.writeDoubleLE(1000 + sequence * 40, 20);
    frame.writeUInt32LE(1920, 28);

    return frame;
  });
  const malformedTiming = Buffer.from(frames[19]!);

  malformedTiming.writeDoubleLE(Number.NaN, 20);
  frames.push(malformedTiming);

  const target = createServer();
  const sockets = new WebSocketServer({ server: target });

  sockets.on('connection', socket => socket.on('message', (data, binary) => socket.send(data, { binary })));

  const base = await listen(target);
  const proxy = await voiceNetworkFaultProxy(base);
  const client = new WebSocket(proxy.base.replace('http:', 'ws:') + '/live', {
    headers: { authorization: 'Bearer disposable-test-fixture' }, handshakeTimeout: 2_000,
  });

  try {
    await once(client, 'open');

    const received = new Promise<Buffer[]>((resolve, reject) => {
      const values: Buffer[] = [];

      client.on('error', reject);
      client.on('message', data => {
        values.push(Buffer.from(data as Buffer));

        if (values.length === frames.length)
          resolve(values);
      });
    });

    frames.forEach(frame => client.send(frame));

    assert.deepEqual(await received, frames, 'Timing inspection cannot change even malformed frames');

    const input = proxy.evidence.input[0]!;

    assert.equal(input.frames, 21);
    assert.equal(input.maxCaptureGapMs, 40);
    assert.ok(input.maxArrivalCaptureSpanMs > 0 && input.maxArrivalCaptureSpanMs <= 760);
    assert.equal(input.maxBinaryBytes, 1952);
    assert.ok(!JSON.stringify(proxy.evidence).includes('capturedAtMs'), 'Retain aggregate numbers, not individual capture headers');
  } finally {
    client.terminate();
    await proxy.close();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await close(target);
  }
});

test('fault proxy preserves a real backend close status instead of fabricating abrupt loss', async () => {
  const target = createServer();
  const sockets = new WebSocketServer({ server: target });

  sockets.on('connection', socket => socket.on('message', () => socket.close(1009, 'disposable-input-bound')));

  const base = await listen(target);
  const proxy = await voiceNetworkFaultProxy(base);
  const client = new WebSocket(proxy.base.replace('http:', 'ws:') + '/live', {
    headers: { authorization: 'Bearer disposable-test-fixture' }, handshakeTimeout: 2_000,
  });

  try {
    await once(client, 'open');

    const closed = once(client, 'close');

    client.send('{"type":"fixture.close"}');

    const [code, reason] = await closed;

    assert.equal(code, 1009);
    assert.equal(reason.toString(), 'disposable-input-bound');
    assert.ok(proxy.evidence.closures.some(item => item.side === 'upstream' && item.code === 1009));
    assert.ok(!JSON.stringify(proxy.evidence).includes('disposable-input-bound'), 'Do not retain close-reason contents');
  } finally {
    client.terminate();
    await proxy.close();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await close(target);
  }
});
