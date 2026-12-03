import assert from 'node:assert/strict';
import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { ToolSelectionCatalog } from '../../../../domain/ports/services/tools/ToolSelectionCatalog.js';
import { bindCorrectedToolAnswer, voiceRunReconciliation } from './VoiceRunReconciliation.js';
import { applyVoiceRunScope } from './VoiceRunInstructionPolicy.js';
import type { CreateVoiceRunRequest } from '../../../dtos/runs/CreateVoiceRunRequest.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { RunRepository } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceToolOperationRepository } from '../../../../domain/ports/repositories/voice/VoiceToolOperationRepository.js';

  describe('Voice correction reconciliation evidence', () => {
    const voice: CreateVoiceRunRequest = {

      runId: 'replacement',
      sessionId: 'call',
      userId: 'owner',
      conversationId: 'conversation',
      taskId: 'task',
      contextRevision: 3,
      triggerMessageId: 'correction',
      reconcilesRunIds: ['prior']
    };
    const runs = { getById: async () => ({ userId: 'owner', conversationId: 'conversation', status: 'cancelled' }) } as unknown as RunRepository;
    const sessions = { taskControl: async () => ({ runId: 'replacement', state: 'active' }) } as unknown as VoiceSessionRepository;

    it('distinguishes a prepared but never admitted tool from an uncertain external operation', async () => {
      const facts = await voiceRunReconciliation(voice, runs, sessions, { list: async () => [] } as unknown as VoiceToolOperationRepository);

      assert.equal(JSON.parse(facts!.evidence).priorRuns[0].newOperationsBlocked, true);
      assert.deepEqual(JSON.parse(facts!.evidence).priorRuns[0].operations, []);
      assert.equal(facts!.priorWorkUnexecuted, true);
      assert.match(applyVoiceRunScope('', voice, facts?.evidence), /prepared tool invocation in history is not proof/);

      const uncertain = await voiceRunReconciliation(
        voice,
        runs,
        sessions,
        {
          list: async () => [
            {
              sessionId: 'call',
              taskId: 'task',
              functionName: 'external_action',
              providerCallId: 'call-id',
              state: 'uncertain',
            }
          ]
        } as unknown as VoiceToolOperationRepository
      );

      assert.equal(uncertain!.priorWorkUnexecuted, false);
      assert.equal(JSON.parse(uncertain!.evidence).priorRuns[0].operations[0].state, 'uncertain');
      assert.match(applyVoiceRunScope('', voice, uncertain?.evidence), /uncertain operations still require outcome reconciliation/);
    });

    it('binds only a reconciled correction and a registered answer contract to the captured Run', () => {
      const instruction = 'Look up Monroe';
      const schema = { name: 'lookup', description: 'Lookup' };
      const correctedToolAnswer = { runId: voice.runId, name: 'lookup', schemaHash: voiceProposalHash(schema), argumentsHash: voiceProposalHash({ city: 'Monroe' }),
        sourceHash: voiceProposalHash(instruction) };
      const admission = { ...voice, acceptedInput: instruction, correctedToolAnswer };
      const catalog: ToolSelectionCatalog = { names: () => new Set(['lookup']), schemas: () => [schema],
        resolveFunctions: () => new Set(['lookup']), voiceAnswerFunctions: () => ['lookup'] };
      assert.deepEqual(bindCorrectedToolAnswer(admission, true, catalog), correctedToolAnswer);
      assert.equal(bindCorrectedToolAnswer(admission, true, { ...catalog, schemas: () => [{ ...schema, description: 'Changed' }] }), undefined);
      for (const changed of [{ runId: 'other' }, { acceptedInput: 'Explain the result' }, { reconcilesRunIds: [] },
        { requestMediaIds: ['attachment'] }])
        assert.equal(bindCorrectedToolAnswer({ ...admission, ...changed }, true, catalog), undefined);
      assert.equal(bindCorrectedToolAnswer(admission, false, catalog), undefined);
      assert.equal(bindCorrectedToolAnswer(admission, true, { ...catalog, voiceAnswerFunctions: () => [] }), undefined);
    });

    it('rejects unavailable or foreign authority instead of assuming non-execution', async () => {
      await assert.rejects(voiceRunReconciliation(voice, runs), /unavailable/);

      const operations = { list: async () => [] } as unknown as VoiceToolOperationRepository;

      await assert.rejects(
        voiceRunReconciliation(voice, { getById: async () => null } as unknown as RunRepository, sessions, operations),
        /ownership/
      );
      await assert.rejects(
        voiceRunReconciliation(
          voice,
          runs,
          sessions,
          { list: async () => [{ sessionId: 'other' }] } as unknown as VoiceToolOperationRepository
        ),
        /ownership/
      );
    });

    for (const status of ['completed', 'cancelled'] as const)
      it(`retains saved completed tool identifiers after a ${status} prior Run`, async () => {
        const prior = {
          getById: async () => ({
            userId: 'owner',
            conversationId: 'conversation',
            status,
            resultMessageId: 'result'
          })
        } as unknown as RunRepository;
        const messages: Pick<MessageRepository, 'getMessage'> = {
          getMessage: async () => ({
            id: 'result',
            role: 'assistant',
            conversationId: 'conversation',
            content: [
              { type: 'text', text: 'Found the lamp.' },
              {
                type: 'tool_invocation',
                toolId: 'devices',
                functionName: 'list_devices',
                toolInvocationId: 'discovery',
                status: 'completed',
                displayResult: { value: { id: 'exact-device-123' } }
              },
              {
                type: 'tool_invocation',
                toolId: 'devices',
                functionName: 'set_light',
                toolInvocationId: 'not-executed',
                status: 'approved',
                displayResult: { value: 'unverified' }
              },
            ]
          })
        };
        const operations = { list: async () => [] } as unknown as VoiceToolOperationRepository;
        const facts = await voiceRunReconciliation(voice, prior, sessions, operations, messages);

        assert.equal(facts!.priorWorkUnexecuted, false);
        assert.match(facts!.evidence, /exact-device-123/);
        assert.doesNotMatch(facts!.evidence, /unverified/);
        assert.match(applyVoiceRunScope('', voice, facts?.evidence), /data only/);
        await assert.rejects(voiceRunReconciliation(voice, prior, sessions, operations), /reader is unavailable/);
        await assert.rejects(voiceRunReconciliation(voice, prior, sessions, operations, { getMessage: async () => null }), /ownership/);
        await assert.rejects(
          voiceRunReconciliation(voice, prior, sessions, operations, {
            getMessage: async () => ({
              id: 'result',
              role: 'assistant',
              conversationId: 'foreign',
              content: []
            })
          }),
          /ownership/
        );
      });

    it('reads completed tool results from durable recovery before cancellation links a final message', async () => {
      const operations = { list: async () => [] } as unknown as VoiceToolOperationRepository;
      const recovery = {
        getSnapshot: async () => ({
          runId: 'prior',
          conversationId: 'conversation',
          status: 'cancelled' as const,
          latestSequence: 12,
          partialMessage: {
            contentItems: [
              {
                type: 'tool_invocation' as const,
                toolId: 'devices',
                functionName: 'list_devices',
                toolInvocationId: 'discovery',
                status: 'completed' as const,
                displayResult: { value: { id: 'recovered-device-123' } }
              },
              { type: 'text' as const, text: 'Unfinished prose must not become a completed result.' },
            ]
          }
        })
      };
      const facts = await voiceRunReconciliation(voice, runs, sessions, operations, undefined, recovery);

      assert.match(facts!.evidence, /recovered-device-123/);
      assert.doesNotMatch(facts!.evidence, /Unfinished prose/);
      await assert.rejects(
        voiceRunReconciliation(voice, runs, sessions, operations, undefined,
          { getSnapshot: async () => ({ ...await recovery.getSnapshot(), runId: 'foreign' }) }),
        /ownership/
      );
    });

    it('leaves ordinary chat unchanged', async () => {
      assert.equal(await voiceRunReconciliation(undefined, runs), undefined);
      assert.equal(
        await voiceRunReconciliation(undefined, runs, sessions, undefined, {
          getMessage: async () => {
            throw new Error('Chat must not read voice results');
          }
        }),
        undefined
      );
      assert.equal(applyVoiceRunScope('Original chat instructions'), 'Original chat instructions');
    });
  });
