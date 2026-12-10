import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import sinon from 'sinon';
import WebSocket from 'ws';
import { VoiceTaskApprovalService } from './VoiceTaskApprovalService.js';
import { VoiceTaskApprovalTargets, type VoiceChildPendingApproval } from './VoiceTaskApprovalTargets.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import { OpenAILiveTextPolicy } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import { VoiceMediaWorkerSession } from '../../../../infrastructure/services/voice/media/VoiceMediaWorkerSession.js';
import type { VoiceContextKind } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceChildApprovalOffer, VoiceDelegationRecord, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';

describe('Child approval command identity at the real media worker boundary', () => {
  const sandbox = sinon.createSandbox();
  let worker: VoiceMediaWorkerSession | undefined;

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    sandbox.restore();
  });

  async function fixture(fallback = false) {
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    const text = sandbox.createStubInstance(OpenAILiveTextPolicy);

    text.truncate.callsFake(value => value);
    const identity: VoiceSessionRecord = {
      sessionId: randomUUID(),
      userId: 'owner',
      conversationId: randomUUID(),
      epoch: 12,
      generation: 34,
      ownerId: 'api',
      modelId: 'openai:gpt-live-1.1',
      voice: 'marin',
      status: 'active',
      supportsSubagents: true,
      contextRevision: 5,
      recordingStatus: 'off',
      usageComplete: false,
      startedAt: 1,
      updatedAt: 2,
      leaseExpiresAt: Date.now() + 60000
    };
    const parent: VoiceDelegationRecord = {
      id: randomUUID(),
      taskId: randomUUID(),
      taskRevision: 7,
      sessionId: identity.sessionId,
      epoch: 1,
      providerDelegationId: randomUUID(),
      runId: randomUUID(),
      status: 'dispatched',
      runAdmitted: true,
      contextRevision: 1,
      offsetMs: 0,
      resultDelivered: false
    };
    const child: VoiceChildPendingApproval = {
      target: {
        runId: randomUUID(),
        parentRunId: parent.runId,
        rootRunId: parent.runId,
        subagentId: randomUUID(),
        conversationId: randomUUID(),
        admissionSequence: 2
      },
      workerName: 'Calculator',
      approval: {
        approvalRequestId: randomUUID(),
        checkpointId: randomUUID(),
        status: 'pending',
        summary: 'Multiply',
        createdAt: new Date().toISOString(),
        gatedToolCalls: [{
          providerCallId: randomUUID(),
          toolName: 'calculator',
          summary: 'Multiply 37 by 64',
          requestedPayloadPreview: { operation: 'multiply', left: 37, right: 64 },
          toolArgumentsHash: createHash('sha256').update('{"operation":"multiply","left":37,"right":64}').digest('hex')
        }]
      }
    };
    const control = sandbox.createStubInstance(WebSocket), audio = sandbox.createStubInstance(WebSocket);

    Object.defineProperty(control, 'readyState', { value: 1 });
    Object.defineProperty(control, 'bufferedAmount', { value: 0 });
    const providerClose = sandbox.stub().resolves();

    worker = new VoiceMediaWorkerSession({
      version: 1,
      type: 'start',
      sessionId: identity.sessionId,
      userId: identity.userId,
      ownerId: identity.ownerId,
      epoch: identity.epoch,
      generation: identity.generation,
      model: 'gpt-live-1.1',
      voice: identity.voice,
      instructions: '',
      history: [],
      transport: 'websocket',
      mediaGeneration: 1
    }, control, audio, async () => true, () => { });
    const received: string[] = [];

    await worker.start((_input, emit) => ({
      appendAudio() { },
      setMicrophoneMuted() { },
      close: providerClose,
      appendContext: (_kind, _content, _delegation, id) => {
        received.push(id);
        emit({ type: 'ack', commandId: id, commandType: 'commentary' });
      }
    }));
    const targets = new VoiceTaskApprovalTargets(repository, runs);

    sandbox.stub(targets, 'currentParent').resolves(true);
    repository.find.callsFake(async () => identity);
    repository.delegations.callsFake(async () => [structuredClone(parent)]);
    const offers: VoiceChildApprovalOffer[] = [];

    repository.claimChildApprovalOffer.callsFake(async (_identity, _parent, offer) => {
      if (fallback) return false;

      offers.push(structuredClone(offer));
      parent.childApprovalOffers = { ...parent.childApprovalOffers, [offer.requestId]: structuredClone(offer) };

      return true;
    });
    const session = {
      identity,
      get contextRevision() {
        return identity.contextRevision;
      },
      entries: () => [],
      emit() { },
      context: (kind: VoiceContextKind, content: string, delegationId?: string | null, id?: string) => {
        worker!.receiveControl({ type: 'context', kind, content, delegationId: delegationId ?? null, id });
      }
    };
    const service = new VoiceTaskApprovalService(repository, runs, text, undefined, targets);

    return { service, session, parent, child, offers, received, control, providerClose, repository };
  }

  for (const fallback of [false, true])
    it(`accepts a generated UUID ${fallback ? 'UI fallback' : 'readback'} and relays its exact provider ACK`, async () => {
      const f = await fixture(fallback);

      await f.service.offerChild(f.session, f.parent, f.child);
      assert.equal(f.received.length, 1);
      const id = f.received[0];

      assert(id.length <= 128);
      assert.match(id, fallback ? /^approval-child-ui:[a-f0-9]{64}$/ : /^approval-child:[a-f0-9]{64}$/);
      const event = JSON.parse(String(f.control.send.firstCall.args[0])).event;

      assert.deepEqual(event, { type: 'ack', commandId: id, commandType: 'commentary' });

      if (!fallback) {
        assert.equal(f.offers[0].commandId, id);
        assert.equal(f.offers[0].fingerprint.length, 64);
        assert.deepEqual(f.offers[0].target, f.child.target);
      }

      sinon.assert.notCalled(f.providerClose);
    });

  for (const fallback of [false, true])
    it(`distinguishes sibling, session, task revision, epoch, generation and material changes for ${fallback ? 'UI' : 'readback'} commands`, async () => {
      const f = await fixture(fallback);

      await f.service.offerChild(f.session, f.parent, f.child);
      const original = f.received[0];

      await f.service.offerChild(f.session, f.parent, f.child);
      assert.equal(f.received[1], original);
      const ids = new Set([original]);

      for (const change of ['sibling', 'session', 'parent', 'task', 'revision', 'epoch', 'generation', 'arguments'] as const) {
        const child = structuredClone(f.child), parent = structuredClone(f.parent), saved = { ...f.session.identity };

        if (change === 'sibling') child.approval.approvalRequestId = randomUUID();

        if (change === 'session') f.session.identity.sessionId = randomUUID();

        if (change === 'parent') parent.id = randomUUID();

        if (change === 'task') parent.taskId = randomUUID();

        if (change === 'revision') parent.taskRevision!++;

        if (change === 'epoch') f.session.identity.epoch++;

        if (change === 'generation') f.session.identity.generation++;

        if (change === 'arguments') child.approval.gatedToolCalls[0].toolArgumentsHash = createHash('sha256').update('changed concrete inputs').digest('hex');

        await f.service.offerChild(f.session, parent, child);
        const id = f.received.at(-1)!;

        assert(!ids.has(id), `${change} must have a distinct command identity`);
        assert(id.length <= 128);
        ids.add(id);
        Object.assign(f.session.identity, saved);
      }
    });

  it('separates readback and UI command identities for the same complete authority', async () => {
    const f = await fixture();

    await f.service.offerChild(f.session, f.parent, f.child);
    const readback = f.received[0];

    delete f.parent.childApprovalOffers;
    f.repository.claimChildApprovalOffer.resolves(false);
    await f.service.offerChild(f.session, f.parent, f.child);
    const fallback = f.received[1];

    assert.notEqual(readback, fallback);
    assert.equal(readback.slice('approval-child:'.length), fallback.slice('approval-child-ui:'.length));
    assert.throws(() => worker!.receiveControl({
      type: 'context',
      kind: 'commentary',
      content: 'test',
      delegationId: null,
      id: 'x'.repeat(129)
    }), /128/);
  });
});
