import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import type { AddressInfo } from 'node:net';

interface OutputDelivery {
  generation: number;
  frames: number;
  firstAt: number | null;
  lastAt: number | null;
  maxFrameSamples: number;
  max100msSamples: number;
}
interface InputDelivery extends Omit<OutputDelivery, 'maxFrameSamples' | 'max100msSamples'> {
  maxBinaryBytes: number;
  maxControlBytes: number;
  peak100msBytes: number;
  maxArrivalGapMs: number;
  maxCaptureGapMs: number;
  maxArrivalCaptureSpanMs: number;
}
interface ProxyEvent {
  type: string;
  payload: Record<string, unknown> & { audio?: string };
  sequence?: number;
  epoch?: number;
  sessionId?: string;
}
function bytes(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return Buffer.from(data);
}
function readEvent(data: RawData): ProxyEvent {
  const event: unknown = JSON.parse(data.toString());
  assert(event !== null && typeof event === 'object' && 'type' in event && typeof event.type === 'string');
  return event as ProxyEvent;
}


/** Disposable loopback transport fault injection; forwards normal GAIA authentication unchanged. */
export async function voiceNetworkFaultProxy(base: string) {
  const target = new URL(base);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname));
  assert.equal(target.protocol, 'http:');
  const controlPath = `/acceptance/disconnect/${randomUUID()}`;
  const sockets = new Set<WebSocket>();
  const outputDeliveryEvidence: OutputDelivery[] = [];
  const inputEvidence: InputDelivery[] = [];
  const closureEvidence: { route: string; side: string; code: number; at: number }[] = [];
  const evidence = {
    connections: 0,
    replacementInputBytes: 0,
    replacementNonzeroBytes: 0,
    lifecycle: [] as Record<string, unknown>[],
    mediaStates: [] as Record<string, unknown>[],
    userConnections: 0,
    authorization: [] as Record<string, unknown>[],
    control: [] as Record<string, unknown>[],
    input: inputEvidence,
    playback: [] as Record<string, unknown>[],
    rtcPlayback: [] as Record<string, unknown>[],
    audio: [] as Record<string, unknown>[],
    outputDelivery: outputDeliveryEvidence,
    closures: closureEvidence
  };
  const server = createServer((incoming, outgoing) => {
    if (incoming.method === 'POST' && incoming.url === controlPath) {
      for (const socket of sockets) socket.terminate();
      outgoing.writeHead(204).end();
      return;
    }
    const upstream = request(new URL(incoming.url ?? '/', target), {
      // A backgrounded emulator can miss idle keep-alive closure. Keep this low-volume fault
      // fixture's HTTP exchanges fresh without retrying requests; WebSocket faults stay separate.
      method: incoming.method, headers: {
        ...incoming.headers,
        host: target.host,
        connection: 'close'
      },
      agent: false, timeout: 25_000,
    }, response => {
      outgoing.writeHead(response.statusCode ?? 502, {
        ...response.headers,
        connection: 'close'
      });
      response.on('error', () => outgoing.destroy());
      response.pipe(outgoing);
    });
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => {
      if (!outgoing.headersSent) { outgoing.writeHead(502); }
      outgoing.end();
    });
    incoming.on('aborted', () => upstream.destroy());
    incoming.pipe(upstream);
  });
  const upgrades = new WebSocketServer({ noServer: true, maxPayload: 524288 });
  server.on('upgrade', (incoming, connection, head) => {
    const address = new URL(incoming.url ?? '/', base);
    if (!['/live', '/session'].includes(address.pathname) || [...address.searchParams].some(([key, value]) =>
      !(key === 'authRenewal' && value === '1') && !(address.pathname === '/session' && key === 'platform' && ['winui', 'android'].includes(value)))) {
      connection.destroy();
      return;
    }
    const upstream = new WebSocket(new URL(address.pathname + address.search, base.replace('http:', 'ws:')), {
      headers: { Authorization: incoming.headers.authorization ?? '' }, handshakeTimeout: 25_000,
    });
    let acceptedClient: WebSocket | undefined;

    sockets.add(upstream);
    // Record direction and numeric status only; close reasons can contain provider data.
    const closed = (side: string, code: number) => {
      if (evidence.closures.length < 100)
        evidence.closures.push({
          route: address.pathname,
          side,
          code,
          at: Date.now()
        });
    };

    upstream.on('close', code => closed('upstream', code));
    upstream.on('error', () => connection.destroy());
    upstream.on('close', (code, reason) => {
      sockets.delete(upstream);

      if (!acceptedClient) {
        connection.destroy();

        return;
      }
      // Real backend closes retain their protocol status. Injected abrupt loss remains abrupt.
      if (code === 1005 || code === 1006 || code === 1015)
        acceptedClient.terminate();
      else acceptedClient.close(code, reason);
    });
    upstream.once('open', () => upgrades.handleUpgrade(incoming, connection, head, client => {
      acceptedClient = client;

      const live = address.pathname === '/live';
      const generation = live ? ++evidence.connections : ++evidence.userConnections;
      sockets.add(client);

      const input: InputDelivery = {
        generation,
        frames: 0,
        firstAt: null,
        lastAt: null,
        maxBinaryBytes: 0,
        maxControlBytes: 0,
        peak100msBytes: 0,
        maxArrivalGapMs: 0,
        maxCaptureGapMs: 0,
        maxArrivalCaptureSpanMs: 0
      };
      let inputWindow: { at: number; bytes: number; capturedAtMs?: number }[] = [];
      let previousAudioArrival: number | undefined;
      let previousAudioCapture: number | undefined;

      if (live) evidence.input.push(input);

      const outputDelivery: OutputDelivery = {
        generation,
        frames: 0,
        firstAt: null,
        lastAt: null,
        maxFrameSamples: 0,
        max100msSamples: 0
      };
      let outputWindow: { at: number; samples: number }[] = [];

      if (live)
        evidence.outputDelivery.push(outputDelivery);

      let outputSamples = 0, lastAudioBucket = -1, lastPlaybackBucket = -1, lastRtcBucket = -1;

      client.on('message', (raw, binary) => {
        const data = bytes(raw);
        if (live) {
          const at = Date.now();

          inputWindow = inputWindow.filter(frame => frame.at > at - 100).slice(-63);

          let capturedAtMs;
          // Observe only numeric timing in the existing PCM header; never retain PCM or change forwarding.
          if (binary && data.length >= 32 && data.readUInt32LE(0) === 0x56494147
            && data[4] === 1 && data.readUInt16LE(6) === 32 && data.readUInt32LE(28) === data.length - 32) {
            const capture = data.readDoubleLE(20);

            if (Number.isFinite(capture) && capture >= 0) {
              capturedAtMs = capture;

              if (previousAudioArrival !== undefined)
                input.maxArrivalGapMs = Math.max(input.maxArrivalGapMs, at - previousAudioArrival);
              if (previousAudioCapture !== undefined)
                input.maxCaptureGapMs = Math.max(input.maxCaptureGapMs, capture - previousAudioCapture);

              previousAudioArrival = at;
              previousAudioCapture = capture;
            }
          }

          inputWindow.push({
            at,
            bytes: data.length,
            capturedAtMs
          });

          const capturedTimes = inputWindow.map(frame => frame.capturedAtMs).filter(value => value !== undefined);

          if (capturedTimes.length > 1)
            input.maxArrivalCaptureSpanMs = Math.max(input.maxArrivalCaptureSpanMs,
              Math.max(...capturedTimes) - Math.min(...capturedTimes));

          input.peak100msBytes = Math.max(input.peak100msBytes, inputWindow.reduce((sum, frame) => sum + frame.bytes, 0));

          if (binary)
            input.maxBinaryBytes = Math.max(input.maxBinaryBytes, data.length);
          else input.maxControlBytes = Math.max(input.maxControlBytes, data.length);
        }
        if (live && !binary) {
          const event = readEvent(data);
          const bucket = Math.floor(Date.now() / 1000);

          if (event.type === 'voice.media.report' && bucket !== lastRtcBucket && evidence.rtcPlayback.length < 4000) {
            lastRtcBucket = bucket;

            const { mediaGeneration, playbackSeconds, playing, receivedBytes, sentBytes, packetsReceived, concealedSamples, jitter } = event.payload;

            evidence.rtcPlayback.push({
              generation,
              at: Date.now(),
              mediaGeneration,
              playbackSeconds,
              playing,
              receivedBytes,
              sentBytes,
              packetsReceived,
              concealedSamples,
              jitter
            });
          }
          if (event.type === 'voice.playback.report' && bucket !== lastPlaybackBucket && evidence.playback.length < 4000) {
            lastPlaybackBucket = bucket;
            const { receivedSequence, playedSamples, queuedSamples, discardedSamples } = event.payload;
            evidence.playback.push({ generation, at: Date.now(), receivedSequence, playedSamples, queuedSamples, discardedSamples });
          }
        }
        if (live && binary) {
          input.frames++;
          input.firstAt ??= Date.now();
          input.lastAt = Date.now();
        }
        if (live && binary && generation > 1) {
          assert.equal(data.readUInt32LE(0), 0x56494147);
          const pcm = data.subarray(32);
          evidence.replacementInputBytes += pcm.length;
          for (const byte of pcm) if (byte !== 0) evidence.replacementNonzeroBytes++;
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary });
      });
      upstream.on('message', (data, binary) => {
        if (!binary) {
          const event = readEvent(data);
          if (live && event.type === 'voice.audio.delta') {
            const samples = Buffer.byteLength(event.payload.audio ?? '', 'base64') / 2;

            outputSamples += samples;

            const now = performance.now();

            outputWindow = outputWindow.filter(frame => frame.at > now - 100).slice(-255);
            outputWindow.push({ at: now, samples });
            outputDelivery.frames++;
            outputDelivery.firstAt ??= Date.now();
            outputDelivery.lastAt = Date.now();
            outputDelivery.maxFrameSamples = Math.max(outputDelivery.maxFrameSamples, samples);
            outputDelivery.max100msSamples = Math.max(outputDelivery.max100msSamples,
              outputWindow.reduce((sum, frame) => sum + frame.samples, 0));

            const bucket = Math.floor(Date.now() / 1000);
            if (bucket !== lastAudioBucket && evidence.audio.length < 4000) {
              lastAudioBucket = bucket;
              evidence.audio.push({ generation, at: Date.now(), outputSamples });
            }
          }
          if (['connection.auth.challenge', 'connection.auth.renewed'].includes(event.type))
            evidence.authorization.push({
              route: address.pathname, generation, type: event.type,
              connectionId: event.payload?.connectionId, revision: event.payload?.revision, expiresAt: event.payload?.expiresAt, receivedAt: Date.now()
            });
          if (live && evidence.control.length < 2000 && /^(voice\.task\.|voice\.session\.|conversation\.entry\.)/.test(event.type))
            evidence.control.push({ generation, type: event.type, sequence: event.sequence, epoch: event.epoch, at: Date.now() });
          if (live && event.type === 'voice.session.media.state' && evidence.mediaStates.length < 100)
            evidence.mediaStates.push({
              generation,
              state: event.payload?.state,
              mediaGeneration: event.payload?.mediaGeneration,
              at: Date.now()
            });
          if (['voice.session.ready', 'voice.session.closed', 'voice.error'].includes(event.type))
            evidence.lifecycle.push({ generation, type: event.type, code: event.payload?.code, reason: event.payload?.reason, epoch: event.epoch, sessionId: event.sessionId, at: Date.now() });
        }
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary });
      });
      client.on('error', () => upstream.terminate());
      client.on('close', code => {
        closed('client', code);
        sockets.delete(client);
        upstream.terminate();
      });
    }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base: origin, controlUrl: origin + controlPath, evidence, close: async () => {
      for (const socket of sockets) socket.terminate();
      upgrades.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}
