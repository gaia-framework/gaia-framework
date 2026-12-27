import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Request, Response } from 'express';
import sinon from 'sinon';
import type { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import {
  callInstructions,
  CodeSpeech,
  needsCodeReadback,
} from '../../../../src/infrastructure/code/speech/CodeSpeech.js';
import { VoiceCall } from '../../../../src/infrastructure/code/speech/VoiceCall.js';
import { VoiceDelegation } from '../../../../src/infrastructure/code/speech/VoiceDelegation.js';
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
      const [, , kind, , , , checkCall, verifyDevice] = mutate.firstCall.args as Parameters<
        CodeHost['mutate']
      >;
      assert.equal(kind, 'queue');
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
