import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { VoiceFirstToolProposal } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';
import { VoiceToolPlanningShadow } from './VoiceToolPlanningShadow.js';

describe('Voice speculative planning diagnostics', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const clock = sandbox.useFakeTimers();
    const entry: VoiceTranscriptEntry = {
      sessionId: 'session', epoch: 1, speaker: 'user', index: 0, revision: 3, id: 'first',
      messageId: 'message', text: 'Check the weather in Monroe, Michigan.', partial: true, startMs: 0, endMs: 2000
    };
    const session = {
      identity: {
        sessionId: 'session', conversationId: 'conversation', userId: 'user', epoch: 1, generation: 1,
        tools: [{ name: 'weather' }], backendModels: { intent: 'same', run: 'same' }
      },
      entries: () => [entry], contextRevision: 3, context: sandbox.stub(), emit: sandbox.stub()
    } satisfies VoiceDelegationSession;
    const proposal: VoiceFirstToolProposal = {
      runId: 'shadow', messageId: 'message', contextRevision: 3, schemaHash: 'schema',
      caption: { entryId: entry.id, revision: entry.revision }, sourceHash: 'input', contextHash: 'context',
      name: 'weather', arguments: '{"city":"Monroe","state":"Michigan"}'
    };
    const select = sandbox.stub().resolves({ firstToolProposal: proposal });
    const info = sandbox.stub();
    const shadow = new VoiceToolPlanningShadow(select, { info });

    return { shadow, session, clock, select, info, proposal, entry };
  }

  it('measures an independently selected tool once, without leaking the proposal or emitting events', async () => {
    const { shadow, session, clock, select, info, proposal } = fixture();
    shadow.observe(session);
    await clock.tickAsync(300);
    shadow.observe(session);
    await clock.tickAsync(399);
    sinon.assert.notCalled(select);
    await clock.tickAsync(1);
    shadow.handoff();
    assert.equal(select.firstCall.args[4], 'shadow');
    assert.equal(select.firstCall.args[0].triggerMessageId, 'message');
    shadow.compare({ ...proposal, runId: 'real', arguments: '{"state":"Michigan","city":"Monroe"}' }, 801);
    shadow.observe(session);
    await clock.tickAsync(1000);
    sinon.assert.calledOnce(select);
    sinon.assert.calledOnceWithExactly(info, 'Voice shadow planning', { outcome: 'match', elapsedMs: 0, leadMs: 101 });
    sinon.assert.notCalled(session.context);
    sinon.assert.notCalled(session.emit);
  });

  it('compares arguments, the exact context and receipt policy independently of the run ID', async () => {
    for (const change of [{ arguments: '{"city":"Denver"}' }, { contextHash: 'other' }, { receiptAnswersRequest: true as const }]) {
      const { shadow, session, clock, info, proposal } = fixture();
      shadow.observe(session);
      await clock.tickAsync(401);
      shadow.compare({ ...proposal, ...change }, 401);
      assert.equal(info.firstCall.args[1].outcome, 'different');
      sandbox.restore();
    }
  });

  for (const event of ['changed', 'closed', 'expired', 'late'] as const) {
    it(`discards an unresolved prediction when ${event}, even when the provider ignores cancellation`, async () => {
      const { shadow, session, clock, select, info, proposal } = fixture();
      let settle!: (result: unknown) => void;
      select.returns(new Promise(resolve => { settle = resolve; }));
      shadow.observe(session);
      await clock.tickAsync(400);
      shadow.handoff();

      if (event === 'expired') await clock.tickAsync(8_000);
      if (event === 'changed') {
        session.contextRevision++;
        shadow.observe(session);
      }
      if (event === 'closed') shadow.close();
      if (event === 'late') shadow.compare(proposal, 400);

      assert.equal(select.firstCall.args[3].aborted, true);
      settle({ firstToolProposal: proposal });
      await clock.tickAsync(1);
      shadow.compare(proposal, 401);
      sinon.assert.calledOnce(info);
      assert.equal(info.firstCall.args[1].outcome, event);
    });
  }

  it('does not predict after handoff, recovery, multiple user captions, or with mismatched models', async () => {
    const { shadow, session, clock, select, entry } = fixture();
    shadow.observe({ ...session, identity: { ...session.identity, epoch: 2 } });
    await clock.tickAsync(500);
    shadow.observe({ ...session, identity: { ...session.identity, delegationMode: 'responses' } });
    await clock.tickAsync(500);
    shadow.observe({ ...session, entries: () => [entry, { ...entry, index: 1 }] });
    await clock.tickAsync(500);
    shadow.observe({ ...session, identity: { ...session.identity, backendModels: { intent: 'a', run: 'b' } } });
    await clock.tickAsync(500);
    shadow.observe(session);
    shadow.handoff();
    await clock.tickAsync(500);
    sinon.assert.notCalled(select);
  });

  it('contains provider and logging failures', async () => {
    const { shadow, session, clock, select, info } = fixture();
    select.rejects(new Error('private provider detail'));
    info.throws();
    shadow.observe(session);
    await clock.tickAsync(500);
    assert.deepEqual(info.firstCall.args[1], { outcome: 'error', elapsedMs: 0 });
    shadow.close();
  });
});
