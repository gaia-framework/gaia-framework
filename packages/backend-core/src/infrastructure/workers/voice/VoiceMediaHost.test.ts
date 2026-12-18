import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startVoiceMediaHost } from './VoiceMediaHost.js';
import { VoiceMediaWorkerConnection } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerConnection.js';
import type { VoiceProviderEvent, VoiceResponsesPlan } from '../../../core/domain/ports/speech/VoiceProvider.js';
import type { MediaAdmission } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerSession.js';
import { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import { startExternalVoiceMediaDirectory } from './startExternalVoiceMediaDirectory.js';

describe('Voice media direct channels', () => {
  it('excludes drained workers from new admissions without treating saturation as process death', async () => {
    const secret = 's'.repeat(32);
    const host = await startVoiceMediaHost({
      sharedSecret: secret,
      maxSessions: 1,
      authorize: async () => false,
      provider: () => {
        throw new Error('No provider should be needed for health or drain');
      }
    });
    const directory = new VoiceMediaWorkerDirectory();
    const monitor = await startExternalVoiceMediaDirectory(directory, [host.endpoint], secret);
    const base = host.endpoint.replace('ws:', 'http:');

    try {
      expect(directory.available).to.equal(true);
      expect((await fetch(base + '/control/drain', { method: 'POST' })).status).to.equal(401);
      expect((await fetch(base + '/control/drain', { method: 'POST', headers: { authorization: `Bearer ${secret}` } })).status).to.equal(202);
      expect((await fetch(base + '/health/ready')).status).to.equal(503);
      expect((await fetch(base + '/health/live')).status).to.equal(200);
      expect(await (await fetch(base + '/metrics')).text()).to.include('gaia_voice_media_draining 1');

      await delay(2100);

      expect(directory.available).to.equal(false);
      expect(() => directory.select()).to.throw('not ready');
    } finally {
      await monitor.stop();
      await host.stop();
    }
  }).timeout(5000);

  it('authenticates, relays binary PCM, correlates control and retires the provider', async () => {
    const secret = randomUUID();
    let stopped = false;
    let samples = 0;
    let providerPlan: VoiceResponsesPlan | undefined;
    const received: VoiceProviderEvent[] = [];
    const host = await startVoiceMediaHost({
      sharedSecret: secret,
      maxSessions: 1,
      authorize: async () => true,
      provider: (input, emit) => {
        providerPlan = input.responsesPlan;
        queueMicrotask(() => emit({
          type: 'ready',
          providerSessionId: 'provider',
          model: 'gpt-live-1.1',
          voice: 'marin',
          sampleRate: 24000
        }));

        return {
          appendAudio: pcm => {
            samples += pcm.byteLength / 2;
            emit({ type: 'audio', pcm });
          },
          appendContext: (_kind, _content, _delegation, id) => emit({ type: 'ack', commandId: id, commandType: 'thinking' }),
          setMicrophoneMuted: () => {},
          close: async () => {
            stopped = true;
            emit({ type: 'closed' });
          }
        };
      }
    });
    const admission: MediaAdmission = {
      version: 1,
      type: 'start',
      sessionId: randomUUID(),
      userId: 'owner',
      ownerId: 'api',
      epoch: 1,
      generation: 1,
      model: 'gpt-live-1.1',
      voice: 'marin',
      instructions: 'test',
      responsesPlan: {
        model: 'test', instructions: '', functions: [{
          name: 'weather', description: 'Read weather', parameters: {
            type: 'object',
            properties: { unit: { type: 'string', enum: ['celsius', 'fahrenheit'] } },
            required: ['unit'],
            additionalProperties: false
          }
        }]
      },
      history: [],
      transport: 'websocket',
      mediaGeneration: 1
    };
    const connection = new VoiceMediaWorkerConnection(host.endpoint, secret, admission, new AbortController().signal, event => received.push(event));

    try {
      await until(() => received.some(event => event.type === 'ready'));
      expect(providerPlan).to.deep.equal(admission.responsesPlan);

      connection.appendAudio(new Uint8Array(960));
      connection.appendContext('thinking', 'test', null, 'command');

      await until(() => received.some(event => event.type === 'audio') && received.some(event => event.type === 'ack'));

      expect(samples).to.equal(480);

      await connection.close();

      expect(stopped).to.equal(true);

      const denied = new WebSocket(`${host.endpoint}/voice-media/v1/${randomUUID()}/control`, { headers: { Authorization: 'Bearer invalid' } });
      const status = await new Promise<number | undefined>(resolve => {
        denied.on('error', () => {});
        denied.on('unexpected-response', (_request, response) => {
          response.resume();
          resolve(response.statusCode);
          denied.terminate();
        });
      });

      expect(status).to.equal(401);
    } finally {
      await connection.close();
      await host.stop();
    }
  });

  it('carries only recognized voice diagnostics across the worker channel without dropping errors', async () => {
    const secret = 's'.repeat(32);
    const received: VoiceProviderEvent[] = [];
    const host = await startVoiceMediaHost({
      sharedSecret: secret,
      maxSessions: 1,
      authorize: async () => true,
      provider: (_input, emit) => {
        const diagnostics = [
          { stage: 'create', httpStatus: 404, body: 'private response', credentials: 'private key' },
          { stage: 'sideband' },
          { stage: 'private context', httpStatus: 401 },
          { stage: 'create', httpStatus: 700 },
          { stage: 'answer', httpStatus: 400.5 }
        ];
        queueMicrotask(() => {
          for (const diagnostic of diagnostics)
            emit({ type: 'error', code: 'live_provider_configuration_invalid', message: 'Check the deployment.', fatal: false, diagnostic });
        });

        return {
          appendAudio: () => {},
          appendContext: () => {},
          setMicrophoneMuted: () => {},
          close: async () => emit({ type: 'closed' })
        };
      }
    });
    const connection = new VoiceMediaWorkerConnection(host.endpoint, secret, {
      version: 1, type: 'start', sessionId: randomUUID(), userId: 'owner', ownerId: 'api',
      epoch: 1, generation: 1, model: 'azure:gpt-live-1.1', voice: 'marin',
      instructions: '', history: [], transport: 'websocket', mediaGeneration: 1
    }, new AbortController().signal, event => received.push(event));

    try {
      await until(() => received.length >= 5);
      const errors = received.filter(event => event.type === 'error');
      expect(errors.map(event => event.diagnostic)).to.deep.equal([
        { stage: 'create', httpStatus: 404 }, { stage: 'sideband' }, undefined, undefined, undefined
      ]);
      expect(errors.every(event => event.code === 'live_provider_configuration_invalid')).to.equal(true);
      expect(JSON.stringify(received)).not.to.contain('private');
    } finally {
      await connection.close();
      await host.stop();
    }
  });

  it('keeps controls responsive while a large Gemini camera frame drains', async () => {
    const events: VoiceProviderEvent[] = [];
    const secret = 'v'.repeat(32);
    const model = 'gemini-live-duplex-1';
    const voice = 'Fola';
    const frame = Buffer.alloc(128 * 1024);
    frame.set([255, 216, 255]);
    frame.set([255, 217], frame.length - 2);
    const jpeg = frame.toString('base64');
    let frames = 0;
    let muted = false;
    const host = await startVoiceMediaHost({
      sharedSecret: secret,
      maxSessions: 1,
      authorize: async () => true,
      provider: (_input, emit) => {
        queueMicrotask(() => emit({ type: 'ready', providerSessionId: 'test', model, voice, sampleRate: 24000 }));
        return {
          appendAudio() {},
          appendVideo(value) { if (value === jpeg) frames++; },
          appendContext() {},
          setMicrophoneMuted(value) { muted = value; },
          async close() { emit({ type: 'closed' }); },
        };
      },
    });
    const connection = new VoiceMediaWorkerConnection(host.endpoint, secret, {
      version: 1, type: 'start', sessionId: randomUUID(), userId: 'owner', ownerId: 'api',
      epoch: 1, generation: 1, model, voice, instructions: '', history: [], transport: 'websocket', mediaGeneration: 1,
    }, new AbortController().signal, event => events.push(event));

    try {
      await until(() => events.some(event => event.type === 'ready'));
      const control = connection['control'];
      connection.appendVideo(jpeg);
      Object.defineProperty(control, 'bufferedAmount', { value: jpeg.length, configurable: true });
      connection.appendVideo(jpeg);
      connection.setMicrophoneMuted(true, 'mute');
      Reflect.deleteProperty(control, 'bufferedAmount');
      await until(() => muted);
      expect(frames).to.equal(1);
      expect(events.some(event => event.type === 'error')).to.equal(false);
    } finally {
      await connection.close();
      await host.stop();
    }
  });

  it('keeps provider stages and identifies a failed worker channel without exposing socket errors', async () => {
    const events: VoiceProviderEvent[] = [];
    const secret = 'w'.repeat(32);
    const model = 'gemini-live-duplex-1';
    const voice = 'Fola';
    const host = await startVoiceMediaHost({
      sharedSecret: secret,
      maxSessions: 1,
      authorize: async () => true,
      provider: (_input, emit) => {
        queueMicrotask(() => emit({ type: 'ready', providerSessionId: 'test', model, voice, sampleRate: 24000 }));
        return {
          appendAudio() {},
          appendContext() {
            emit({
              type: 'error', code: 'test', message: 'Test', fatal: false,
              diagnostic: { stage: 'interaction_stream', httpStatus: 429 },
            });
            emit({
              type: 'error', code: 'unknown_stage', message: 'Test', fatal: false,
              diagnostic: { stage: 'sensitive provider details', httpStatus: 503 },
            });
          },
          setMicrophoneMuted() {},
          async close() { emit({ type: 'closed' }); },
        };
      },
    });
    const connection = new VoiceMediaWorkerConnection(host.endpoint, secret, {
      version: 1, type: 'start', sessionId: randomUUID(), userId: 'owner', ownerId: 'api',
      epoch: 1, generation: 1, model, voice, instructions: '', history: [], transport: 'websocket', mediaGeneration: 1,
    }, new AbortController().signal, event => events.push(event));

    try {
      await until(() => events.some(event => event.type === 'ready'));
      connection.appendContext('reply', 'Test', null, 'command');
        await until(() => events.filter(event => event.type === 'error').length === 2);
        const [known, unknown] = events.filter(event => event.type === 'error');
        expect(known.diagnostic).to.deep.equal({ stage: 'interaction_stream', httpStatus: 429 });
        expect(unknown.code).to.equal('unknown_stage');
        expect(unknown.diagnostic).to.equal(undefined);

      connection['audio'].emit('error', new Error('sensitive socket error'));
      connection['control'].emit('error', new Error('sensitive socket error'));
      const failures = events.filter(event => event.type === 'error' && event.fatal);
      expect(failures).to.have.length(1);
      expect(failures[0]).to.deep.include({
        code: 'voice_media_transport_failed', recoverable: true, diagnostic: { stage: 'worker_audio' }
      });
      expect(JSON.stringify(events)).not.to.contain('sensitive');
    } finally {
      await connection.close();
      await host.stop();
    }
  });

  it('rejects stale ownership before connecting a provider', async () => {
    let created = false;
    const host = await startVoiceMediaHost({
      sharedSecret: 'a'.repeat(32),
      maxSessions: 1,
      authorize: async () => false,
      provider: () => {
        created = true;

        throw new Error('Must not connect');
      }
    });
    const events: VoiceProviderEvent[] = [];
    const connection = new VoiceMediaWorkerConnection(host.endpoint, 'a'.repeat(32), {
      version: 1,
      type: 'start',
      sessionId: randomUUID(),
      userId: 'owner',
      ownerId: 'old-api',
      epoch: 1,
      generation: 1,
      model: 'gpt-live-1.1',
      voice: 'marin',
      instructions: '',
      history: [],
      transport: 'websocket',
      mediaGeneration: 1
    },
      new AbortController().signal, event => events.push(event));

    try {
      await until(() => events.some(event => event.type === 'closed'));

      expect(created).to.equal(false);
    }
    finally {
      await connection.close();
      await host.stop();
    }
  });
});

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;

  while (!check() && Date.now() < deadline)
    await delay(10);

  expect(check(), 'condition before deadline').to.equal(true);
}

describe('Voice media host shutdown ownership', () => {
  it('waits for provider startup and durable retirement before releasing host resources', async () => {
    let beginProvider: (() => void) | undefined;
    let releaseRetirement: (() => void) | undefined;
    let providerStarted = false;
    let providerClosed = false;
    let retired = false;
    let stopped = false;
    const host = await startVoiceMediaHost({
      sharedSecret: 's'.repeat(32),
      maxSessions: 1,
      authorize: async () => true,
      retired: async () => {
        retired = true;
        await new Promise<void>(resolve => { releaseRetirement = resolve; });
      },
      provider: async () => {
        providerStarted = true;
        await new Promise<void>(resolve => { beginProvider = resolve; });

        return {
          appendAudio: () => {},
          appendContext: () => {},
          setMicrophoneMuted: () => {},
          close: async () => { providerClosed = true; }
        };
      }
    });
    const connection = new VoiceMediaWorkerConnection(host.endpoint, 's'.repeat(32), {
      version: 1, type: 'start', sessionId: randomUUID(), userId: 'owner', ownerId: 'api',
      epoch: 1, generation: 1, model: 'gpt-live-1.1', voice: 'marin', instructions: '',
      history: [], transport: 'websocket', mediaGeneration: 1
    }, new AbortController().signal, () => {});

    await until(() => providerStarted);

    const stopping = host.stop().then(() => { stopped = true; });

    try {
      await until(() => retired);

      expect(stopped).to.equal(false);
      releaseRetirement?.();

      await delay(20);

      expect(stopped).to.equal(false);
      beginProvider?.();

      await stopping;

      expect(providerClosed).to.equal(true);
      expect(stopped).to.equal(true);
    } finally {
      beginProvider?.();
      releaseRetirement?.();

      await stopping;
      await connection.close();
    }
  });
});
