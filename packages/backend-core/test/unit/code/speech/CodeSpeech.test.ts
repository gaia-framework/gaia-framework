import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import type { Request, Response } from 'express';
import sinon from 'sinon';
import type { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import {
  callInstructions,
  CodeSpeech,
  needsCodeReadback,
} from '../../../../src/infrastructure/code/speech/CodeSpeech.js';
import { VoiceCall } from '../../../../src/infrastructure/code/speech/VoiceCall.js';
import { VoiceDelegation, voiceTarget } from '../../../../src/infrastructure/code/speech/delegation/VoiceDelegation.js';
import { CodeError } from '../../../../src/modules/code/domain/Session.js';

describe('Code voice delegation instructions', () => {
  it('requires read-back consistently for both GPT Live hosts and Google Duplex', () => {
    for (const id of [
      'azure:gpt-live-1.1',
      'openai:gpt-live-1.1',
      'openai:gpt-live-1.2',
      'google:gemini-live-duplex-1',
    ]) {
      assert.equal(needsCodeReadback(id), true, id);
      assert.match(callInstructions(undefined, true, false, needsCodeReadback(id)), /confirm instruction/);
    }
    assert.equal(needsCodeReadback('azure:gpt-realtime-2.1'), false);
    assert.equal(needsCodeReadback('vertex:gemini-3.8-live'), false);
  });

  it('opens a Duplex return channel only when Code delegation is enabled', () => {
    assert.doesNotMatch(callInstructions(undefined, false, true), /gaia_task/);
    assert.doesNotMatch(callInstructions(undefined, true, false), /gaia_task/);
    const instructions = callInstructions(undefined, true, true);
    assert.match(instructions, /call gaia_task immediately/);
    assert.match(instructions, /confirm instruction and cancel instruction/);
  });
});

function gate() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

describe('Code speech retries', () => {
  it('shares first-task creation and archival before acknowledging any identical frame', async () => {
    const db = new DatabaseSync(':memory:');
    const lifetime = new AbortController();
    const owner = 'owner';
    const device = 'paired-device';
    const id = 'new-task';
    const creating = gate();
    const created = gate();
    const saving = gate();
    const saved = gate();
    const mutate = sinon.stub().callsFake(async () => {
      creating.release();
      await created.waiting;
      return { id };
    });
    const write = sinon.stub().callsFake(async (work: () => Promise<unknown>) => {
      if (mutate.called) {
        saving.release();
        await saved.waiting;
      }
      return work();
    });
    const requests: Promise<unknown>[] = [];
    try {
      db.exec('CREATE TABLE jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL)');
      db.prepare('INSERT INTO jobs VALUES (?, ?)').run(id, owner);
      const host = {
        lifetimeSignal: lifetime.signal,
        journal: { db },
        config: () => ({ speech: true }),
        grant: () => ({ local: false }),
        models: () => ['coder'],
        read: () => ({ id, owner, state: 'running', history: [] }),
        write,
        mutate,
      } as unknown as CodeHost;
      const speech = new CodeSpeech(host);
      const target = voiceTarget(host, owner, { targetId: 'target', model: 'coder' });
      const bridge = new VoiceDelegation(host, owner, undefined, target);
      const call = new VoiceCall(owner, device, undefined, () => speech.disconnect(device), bridge);
      const transport = { write: sinon.spy(), close: sinon.spy(), notify: sinon.spy() };
      speech['calls'].set(device, call);
      call.attach(transport);
      call.ready();
      call.transcript('user', 'Code task, run the tests.');
      const recheck = sinon.stub().resolves();
      const exchange = (pcm = 'AAA=', account = owner) =>
        speech.handle({
          owner: account,
          device,
          path: '/voice/exchange',
          recheck,
          verify: sinon.stub().resolves(),
          req: { method: 'POST', body: { id: call.id, sequence: 0, pcm } } as Request,
          res: {} as Response,
        });
      let delivered = 0;
      const send = () => {
        const request = exchange().then((batch) => {
          delivered++;
          return batch;
        });
        requests.push(request);
      };
      send();
      await creating.waiting;
      send();
      await assert.rejects(exchange('AQI='), { status: 409 });
      await assert.rejects(exchange('AAA=', 'other'), { status: 410 });
      await setImmediate();
      assert.equal(delivered, 0, 'a retry returned before task creation');
      created.release();
      await saving.waiting;
      send();
      await setImmediate();
      assert.equal(delivered, 0, 'a retry returned before archival');
      saved.release();
      const batches = await Promise.all(requests);
      assert.equal(delivered, 3);
      assert.ok(batches.every((batch) => batch === batches[0]));
      assert.equal((batches[0] as { sessionId?: string }).sessionId, id);
      call.transcript('user', 'Code task, run a second check.');
      assert.deepEqual(await exchange(), batches[0]);
      sinon.assert.calledOnce(transport.write);
      sinon.assert.calledOnce(transport.notify);
      sinon.assert.calledOnce(mutate);
      sinon.assert.calledOnce(recheck);
      sinon.assert.calledTwice(write);
      assert.equal(speech['archive'].history(owner, id).messages.length, 2);
    } finally {
      created.release();
      saved.release();
      await Promise.allSettled(requests);
      lifetime.abort();
      db.close();
    }
  });
});

describe('Code speech hang-up', () => {
  it('keeps the paired device check on a delegated queue after hang-up and honors revocation', async () => {
    const db = new DatabaseSync(':memory:');
    const lifetime = new AbortController();
    const owner = 'owner';
    const device = 'paired-device';
    const id = 'running-task';
    const mutate = sinon.stub().resolves({ id });
    const recheck = sinon.stub().resolves();
    const verify = sinon.stub().resolves();

    try {
      db.exec('CREATE TABLE jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL)');
      db.prepare('INSERT INTO jobs VALUES (?, ?)').run(id, owner);
      const host = {
        lifetimeSignal: lifetime.signal,
        journal: { db },
        config: () => ({ speech: true }),
        write: (work: () => Promise<unknown>) => work(),
        read: () => ({
          id,
          owner,
          state: 'running',
          history: [],
          model: 'coder',
          version: 1,
          permissions: { debug: false, autoApprove: true },
        }),
        mutate,
      } as unknown as CodeHost;
      const speech = new CodeSpeech(host);
      // Seed only the already connected provider. Run the actual exchange, delegation, archive and stop.
      const call = new VoiceCall(
        owner,
        device,
        id,
        () => speech.disconnect(device),
        new VoiceDelegation(host, owner, id),
      );
      speech['calls'].set(device, call);
      call.attach({ write: sinon.spy(), close: sinon.spy() });
      call.ready();
      call.transcript('user', 'Code task, run the tests again.');
      const post = (path: string) =>
        speech.handle({
          owner,
          device,
          path,
          recheck,
          verify,
          req: { method: 'POST', body: { id: call.id, sequence: 0 } } as Request,
          res: {} as Response,
        });

      await post('/voice/exchange');
      sinon.assert.calledOnce(mutate);
      const [, , kind, , , , options] = mutate.firstCall.args as Parameters<CodeHost['mutate']>;
      assert.equal(kind, 'queue');
      assert.ok(options);
      const { revalidate: checkCall, verifySession: verifyDevice } = options;
      assert.ok(checkCall && verifyDevice);
      await checkCall();
      assert.deepEqual(await post('/voice/stop'), { closed: true });
      assert.equal(call.closed, true);
      await assert.rejects(post('/voice/exchange'), { status: 410 });
      await assert.rejects(checkCall(), { status: 410 });

      // A queued turn outlives the call but cannot outlive the device authorization.
      await verifyDevice();
      sinon.assert.calledOnce(verify);
      verify.rejects(new CodeError(401, 'Device revoked'));
      await assert.rejects(verifyDevice(), { status: 401 });
      sinon.assert.calledTwice(verify);
    } finally {
      lifetime.abort();
      db.close();
    }
  });
});
