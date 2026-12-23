import { ConfigReader, ConfigService } from '@gaia-framework/config';
import { MemoryContextAppServiceImpl } from '../../memory/MemoryContextAppServiceImpl.js';
import { ContextScopeResolverImpl } from '../../projects/ContextScopeResolverImpl.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../domain/models/projects/ContextScope.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { InstructionResolverImpl } from '../../instructions/InstructionResolverImpl.js';
import { WinstonLoggerService } from '../../../../infrastructure/services/logging/WinstonLoggerService.js';
import { VoiceTaskIntentResolver } from './VoiceTaskIntentResolver.js';
import { dependentRequestInstructions } from '../intake/VoiceRequestIntakePolicy.js';
import { LLMProviderRegistryImpl } from '../../../../infrastructure/ai/llm/LLMProviderRegistryImpl.js';
import { OpenAILLMProvider } from '../../../../infrastructure/ai/llm/providers/openai/OpenAILLMProvider.js';
import { ConversationRepositoryImpl } from '../../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js';
import { OpenAILiveTextPolicy } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import type { VoiceRunAdmission } from '../runs/VoiceRunAdmission.js';
import type { VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';

for (const profile of ['legacy', 'scoped'] as const)
  describe('Voice intent uses GAIA reasoning context: ' + profile, () => {
    const sandbox = sinon.createSandbox();

    afterEach(() => sandbox.restore());

    function fixture(result: object, admission?: VoiceRunAdmission, config?: ConfigService) {
      const registry = sandbox.createStubInstance(LLMProviderRegistryImpl);
      const provider = sandbox.createStubInstance(OpenAILLMProvider);
      const conversations = sandbox.createStubInstance(ConversationRepositoryImpl);
      const instructions = sandbox.createStubInstance(InstructionResolverImpl);
      const text = sandbox.createStubInstance(OpenAILiveTextPolicy);
      const logger = sandbox.createStubInstance(WinstonLoggerService);

      registry.getLlmProviderForModel.resolves(provider);
      conversations.getConversationById.resolves({
        id: 'conversation',
        title: 'Voice test',
        userId: 'owner',
        model: 'openai/reasoning-model'
      });
      provider.getResponse.resolves({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify(result) }] });
      text.truncate.callsFake(value => value);
      const session: VoiceDelegationSession = {
        identity: {
          sessionId: 'session',
          userId: 'owner',
          conversationId: 'conversation',
          epoch: 1,
          generation: 1,
          intentReviewProfile: profile
        },
        contextRevision: 1,
        entries: () => [],
        context() { },
        emit() { }
      };

      return {
        text,
        registry,
        conversations,
        instructions,
        provider,
        session,
        logger,
        resolver: new VoiceTaskIntentResolver(registry, conversations, text, instructions, logger, admission, undefined, undefined, config)
      };
    }

    it('reports an oversized goal by schema field without logging mail content or accepting a truncated request', async () => {
      const s = fixture({
        action: 'new', interpretation: 'identified_request', evidenceId: 'review', consumedText: 'Draft a reply.',
        supportingEvidenceIds: ['review'], requestGoal: 'Private mail details '.repeat(10), resolvedInstruction: 'Draft a reply.',
      });

      await assert.rejects(s.resolver.resolve(s.session, [], 'Draft a reply.', false, false, undefined,
        { evidenceId: 'review' }), { name: 'VoiceIntentValidationError', message: 'voice_intent_invalid_schema' });
      const warnings = JSON.stringify(s.logger.warn.args);
      assert.match(warnings, /requestGoal/);
      assert.doesNotMatch(warnings, /Private mail details/);
    });

    for (const scenario of [
      {
        name: 'wrong evidence identity',
        patch: { evidenceId: 'another-review' },
        reason: 'voice_evidence_id_mismatch'
      },
      {
        name: 'empty consumption',
        patch: { consumedText: '' },
        reason: 'voice_evidence_consumption_empty'
      },
      {
        name: 'unrelated prefix',
        patch: { consumedText: 'Private unrelated input' },
        reason: 'voice_evidence_prefix_mismatch'
      },
      {
        name: 'input overrun',
        patch: { consumedText: 'Hello. More invented input.' },
        reason: 'voice_evidence_prefix_mismatch'
      }
    ])
      it('rejects ' + scenario.name + ' with a specific safe reason', async () => {
        const s = fixture({
          action: 'none',
          interpretation: 'conversation',
          evidenceId: 'review',
          consumedText: 'Hello.',
          supportingEvidenceIds: ['review'],
          ...scenario.patch
        });

        await assert.rejects(s.resolver.resolve(s.session, [], 'Hello.', false, false, undefined,
          { evidenceId: 'review' }), { name: 'VoiceIntentValidationError', message: scenario.reason });
        const validation = s.logger.info.getCalls().find(call => call.args[0] === 'Voice intent validation');

        assert.equal(validation?.args[1]?.reason, scenario.reason);
        assert(!JSON.stringify(s.logger.info.args).includes('Private unrelated input'));
        sinon.assert.calledOnce(s.provider.getResponse);
      });

    it('distinguishes Activity tracking from voice-task cancellation only when tracking is available', async () => {
      const input = 'Please pause my tracking assignment Silver Moon.';
      const s = fixture({ action: 'new', interpretation: 'identified_request', evidenceId: 'track',
        requestGoal: 'Review the requested pause', consumedText: input, supportingEvidenceIds: ['track'], resolvedInstruction: input });
      const resolve = () => s.resolver.resolve(s.session, [], input, false, false, undefined,
        { evidenceId: 'track', reviewScope: 'delegated_request' });
      await resolve();
      assert.doesNotMatch(s.provider.getResponse.lastCall.args[0].instructions ?? '', /named read-only tracking assignment/);
      s.session.identity.tools = [{ name: 'control_tracking' }];
      await resolve();
      assert.match(s.provider.getResponse.lastCall.args[0].instructions ?? '', /new backend lookup and owner review/);
    });

    it('includes the configured role for delegated requests without treating it as consent', async () => {
      const input = 'Two tacos, one without cheese.';
      const s = fixture({ action: 'new', interpretation: 'identified_request', evidenceId: 'order',
        requestGoal: 'Update the pickup cart', consumedText: input, supportingEvidenceIds: ['order'], resolvedInstruction: input });
      const conversation = { userId: 'owner', title: 'Pickup', model: 'openai/reasoning-model', assistantId: 'stand' };
      s.conversations.getConversationById.resolves(conversation);
      s.instructions.resolve.resolves('Take pickup orders at this stand.');
      await s.resolver.resolve(s.session, [], input, false, false, undefined, { evidenceId: 'order', reviewScope: 'delegated_request' });

      sinon.assert.calledOnceWithExactly(s.instructions.resolve, { userId: 'owner', resolvedConversation: conversation });
      const options = s.provider.getResponse.firstCall.args[0];
      const message = options.messages[0].content[0];
      assert(message.type === 'text');
      assert.equal(JSON.parse(message.text).requestContext, 'Take pickup orders at this stand.');
      assert.match(options.instructions ?? '', /transcript can drop connecting words/);
      assert.match(options.instructions ?? '', /one specific question/);
      assert(!options.instructions?.includes('Take pickup orders at this stand.'));

      s.provider.getResponse.resolves({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify({
        action: 'none', interpretation: 'conversation', evidenceId: 'order', consumedText: input, supportingEvidenceIds: ['order']
      }) }] });
      await s.resolver.resolve(s.session, [], input, false, false, undefined, { evidenceId: 'order', reviewScope: 'existing_work' });
      const review = s.provider.getResponse.lastCall.args[0].messages[0].content[0];
      assert(review.type === 'text');
      assert.equal(JSON.parse(review.text).requestContext, undefined);
      const pending = { taskId: 'parent', run: null, input: 'Checkout', childApprovalsOmitted: true };
      await s.resolver.resolve(s.session, [pending], input, false, false, undefined, { evidenceId: 'order', reviewScope: 'delegated_request' });
      const withPendingApproval = s.provider.getResponse.lastCall.args[0].messages[0].content[0];
      assert(withPendingApproval.type === 'text');
      assert.equal(JSON.parse(withPendingApproval.text).requestContext, undefined);
      sinon.assert.calledOnce(s.instructions.resolve);
    });

    it('selects the exact pinned reasoning model timeout and otherwise uses the configured fallback', async () => {
      const admission = { createVoiceRun: sandbox.stub(), decideFirstTool: sandbox.stub().resolves({ action: 'none' }) };
      const config = new ConfigService(new ConfigReader({ voiceMedia: {
        singleDecisionTimeoutMs: 4_000,
        singleDecisionTimeoutOverrides: { 'openai/reasoning-model': 1_000, 'azure/gpt-6.2-sol': 2_500 }
      } }));
      const s = fixture({}, admission, config);
      const timeouts = sandbox.stub(AbortSignal, 'timeout').callThrough();
      const resolve = async (model: string) => {
        s.session.identity.backendModels = { intent: model, run: model };
        await s.resolver.resolve(s.session, [], 'Hello.', false, false, new AbortController().signal, {
          evidenceId: 'review', firstHandoff: {
            conversationId: 'conversation', userId: 'owner', sessionId: 'session', runId: 'run',
            triggerMessageId: 'message', taskId: 'task', contextRevision: 1, model
          }
        });
      };

      await resolve('azure/gpt-6.2-sol');
      await resolve('openai/gpt-6.2-sol');
      await resolve('azure/gpt-6.2-sol-preview');
      assert.deepEqual(timeouts.args, [[2_500], [4_000], [4_000]]);
      sinon.assert.calledThrice(admission.decideFirstTool);
      sinon.assert.notCalled(s.provider.getResponse);
    });

    it('uses ordinary review after a first-tool timeout and honors caller cancellation', async () => {
      const controller = new AbortController();
      const admission = { createVoiceRun: sandbox.stub(), decideFirstTool: sandbox.stub() };
      const config = sandbox.createStubInstance(ConfigService);
      config.getOptionalNumber.withArgs('voiceMedia.singleDecisionTimeoutMs').returns(2_500);
      const s = fixture({ action: 'none', interpretation: 'conversation', evidenceId: 'review',
        consumedText: 'Hello.', supportingEvidenceIds: ['review'] }, admission, config);
      const evidence = { evidenceId: 'review', firstHandoff: {
        conversationId: 'conversation', userId: 'owner', sessionId: 'session', runId: 'run',
        triggerMessageId: 'message', taskId: 'task', contextRevision: 1
      } };
      const resolve = () => s.resolver.resolve(s.session, [], 'Hello.', false, false, controller.signal, evidence);

      const deadline = new AbortController();
      const timeouts = sandbox.stub(AbortSignal, 'timeout').callThrough();
      const timeout = timeouts.withArgs(2_500).returns(deadline.signal);
      admission.decideFirstTool.callsFake(() => {
        queueMicrotask(() => deadline.abort(new DOMException('Preview timed out', 'TimeoutError')));
        return new Promise(() => { });
      });
      assert.equal((await resolve()).action, 'none');
      sinon.assert.calledOnce(s.provider.getResponse);
      sinon.assert.calledOnce(admission.decideFirstTool);
      assert.notEqual(admission.decideFirstTool.firstCall.args[3], controller.signal);
      sinon.assert.calledWith(s.logger.warn, sinon.match.string, sinon.match({ reason: 'timeout', budgetMs: 2_500 }));
      s.logger.warn.resetHistory();
      timeout.returns(new AbortController().signal);

      admission.decideFirstTool.callsFake(() => {
        queueMicrotask(() => controller.abort());
        return new Promise(() => { });
      });
      await assert.rejects(resolve(), { name: 'AbortError' });
      sinon.assert.calledOnce(s.provider.getResponse);
      sinon.assert.notCalled(s.logger.warn);
    });

    it('keeps the original eight-second budget and distinguishes selector errors from timeouts', async () => {
      const admission = { createVoiceRun: sandbox.stub(), decideFirstTool: sandbox.stub().rejects(new Error('provider error')) };
      const s = fixture({ action: 'none', interpretation: 'conversation', evidenceId: 'review',
        consumedText: 'Hello.', supportingEvidenceIds: ['review'] }, admission);
      const evidence = { evidenceId: 'review', firstHandoff: {
        conversationId: 'conversation', userId: 'owner', sessionId: 'session', runId: 'run',
        triggerMessageId: 'message', taskId: 'task', contextRevision: 1
      } };

      const result = await s.resolver.resolve(s.session, [], 'Hello.', false, false, new AbortController().signal, evidence);

      assert.equal(result.action, 'none');
      sinon.assert.calledOnce(s.provider.getResponse);
      sinon.assert.calledWith(s.logger.warn, sinon.match.string, sinon.match({ reason: 'selector_error', budgetMs: 8_000 }));
      assert.doesNotMatch(JSON.stringify(s.logger.warn.args), /provider error/);
    });

    it('permits pending interpretation to consume no input', async () => {
      const s = fixture({
        action: 'pending',
        interpretation: 'insufficient_evidence',
        evidenceId: 'review',
        consumedText: '',
        supportingEvidenceIds: ['review']
      });
      const result = await s.resolver.resolve(s.session, [], 'Could you', false, false, undefined, { evidenceId: 'review' });

      assert.equal(result.consumedCharacters, 0);
      assert.equal(result.action, 'pending');
    });

    it('publishes the conditional instruction requirement in both the prompt and JSON schema', async () => {
      const s = fixture({
        action: 'none',
        interpretation: 'conversation',
        evidenceId: 'review',
        consumedText: 'Hello.',
        supportingEvidenceIds: ['review']
      });

      await s.resolver.resolve(s.session, [], 'Hello.', false, false, undefined, { evidenceId: 'review' });
      const instructions = s.provider.getResponse.firstCall.args[0].instructions!;

      assert.match(instructions, /For action new or correct, resolvedInstruction is required/);
      const encoded = instructions.match(/\{"\$schema":[^\n]+\}/)?.[0];

      assert(encoded, 'The model must receive the JSON schema');
      const schema = JSON.parse(encoded);

      assert(!schema.required.includes('resolvedInstruction'), 'Unrelated actions must not require an instruction');
      assert.deepEqual(schema.allOf, [{
        if: { properties: { action: { enum: ['new', 'correct'] } }, required: ['action'] },
        then: { required: ['resolvedInstruction'] }
      }]);
      assert.match(schema.properties.resolvedInstruction.description, /Required for new and correct/);
      assert.equal(s.provider.getResponse.firstCall.args[0].outputFormat, 'json_object');
    });

    for (const action of ['new', 'correct'] as const)
      it('requires a complete instruction for ' + action + ' without weakening semantic checks', async () => {
        const input = 'Turn on the bedroom lamp instead.';
        const proposal = {
          action,
          interpretation: 'identified_request',
          requestGoal: 'Turn on the bedroom lamp',
          evidenceId: 'review',
          consumedText: input,
          supportingEvidenceIds: ['review'],
          ...(action === 'correct' ? { taskId: 'task', baseTaskRevision: 2 } : {})
        };
        const s = fixture(proposal);
        const tasks = [{ taskId: 'task', taskRevision: 2, input: 'Turn on the kitchen lamp.', run: null }];
        const evidence = {
          evidenceId: 'review',
          reviewScope: action === 'new' ? 'delegated_request' as const : 'existing_work' as const
        };

        await assert.rejects(s.resolver.resolve(s.session, tasks, input, false, false, undefined, evidence), /Missing resolved instruction/);
        s.provider.getResponse.resolves({
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify({ ...proposal, resolvedInstruction: input }) }]
        });
        const result = await s.resolver.resolve(s.session, tasks, input, false, false, undefined, evidence);

        assert.equal(result.action, action);
        assert.equal(result.resolvedInstruction, input);
      });

    it('uses the pinned intent model while retaining settings and ownership checks', async () => {
      const s = fixture({ action: 'none' });

      s.session.identity.backendModels = { intent: 'azure/gpt-5.6-luna', run: 'azure/gpt-6-astra' };

      await s.resolver.resolve(s.session, [], 'hello', false, false);

      sinon.assert.calledWith(s.registry.getLlmProviderForModel, 'azure/gpt-5.6-luna');
      assert.equal(s.provider.getResponse.firstCall.args[0].model, 'azure/gpt-5.6-luna');
      assert.equal(s.provider.getResponse.firstCall.args[0].settings, undefined);

      s.conversations.getConversationById.resolves({
        id: 'conversation',
        title: 'Foreign',
        userId: 'other',
        model: 'openai/model'
      });

      await assert.rejects(s.resolver.resolve(s.session, [], 'hello', false, false));
      sinon.assert.calledOnce(s.provider.getResponse);
    });

    it('uses the session-pinned intent effort without inheriting Run settings', async () => {
      const s = fixture({ action: 'none' });

      s.session.identity.backendModels = { intent: 'azure/gpt-6-luna', intentReasoningEffort: 'none', run: 'azure/gpt-6-astra' };
      await s.resolver.resolve(s.session, [], 'hello', false, false);
      assert.deepEqual(s.provider.getResponse.firstCall.args[0].settings, { reasoningEffort: 'none' });
      assert.equal(s.provider.getResponse.firstCall.args[0].model, 'azure/gpt-6-luna');
    });

    for (const fresh of [false, true]) {
      it('distinguishes history lookup from conversational readback after reconnect, Fresh=' + fresh, async () => {
        const input = 'What did we decide in earlier chats?';
        const s = fixture({
          action: 'none', interpretation: 'conversation', evidenceId: 'review',
          consumedText: input, supportingEvidenceIds: ['review']
        });
        s.session.identity.epoch = 2;
        s.conversations.getConversationById.resolves({
          id: 'conversation', title: 'Call', userId: 'owner', model: 'openai/gpt-5.4-mini', fresh
        });
        await s.resolver.resolve(s.session, [], input, false, false, undefined,
          { evidenceId: 'review', reviewScope: 'delegated_request', pendingRequests: [] });
        const instructions = s.provider.getResponse.firstCall.args[0].instructions!;
        if (fresh) {
          assert.match(instructions, /Earlier chats are unavailable/);
          assert.doesNotMatch(instructions, /read-only backend lookup/);
        } else {
          assert.match(instructions, /read-only backend lookup/);
          assert.match(instructions, /already available in the current call/);
        }
      });
    }

    it('uses conversational intake instructions without the legacy pending-request procedure', async () => {
      const input = 'I saw a kite by the lake.';
      const s = fixture({
        action: 'none',
        interpretation: 'conversation',
        evidenceId: 'review',
        consumedText: input,
        supportingEvidenceIds: ['review']
      });

      Object.assign(s.session.identity, {});
      const result = await s.resolver.resolve(s.session, [], input, false, false, undefined,
        { evidenceId: 'review', reviewScope: 'delegated_request', pendingRequests: [] });

      assert.equal(result.action, 'none');

      const instructions = s.provider.getResponse.firstCall.args[0].instructions!;

      assert.match(instructions, /Conversational delegation intake/);
      assert.doesNotMatch(instructions, /pendingRequests retain unresolved requests/);
      assert.match(instructions, /entire present canonical user message/);

      assert(instructions.endsWith('\n' + dependentRequestInstructions));

      assert.equal(instructions.split(dependentRequestInstructions).length, 2);
    });

    for (const variant of ['allowed', 'unrelated', 'running', 'cancelled', 'control_cancelled', 'no_target'] as const)
      it(`validates bounded continuation authority (${variant})`, async () => {
        const input = ' Then turn on the discovered lamp.';
        const target = variant === 'unrelated' ? 'other-task' : 'source-task';
        const s = fixture({
          action: 'new',
          interpretation: 'identified_request',
          requestGoal: 'Turn on discovered lamp',
          resolvedInstruction: 'Turn on device-test-123.',
          evidenceId: 'review',
          consumedText: input,
          supportingEvidenceIds: ['review'],
          ...(variant === 'no_target' ? {} : { followUpTaskId: target })
        });

        Object.assign(s.session.identity, {});
        const task = {
          taskId: target,
          taskRevision: 1,
          controlState: variant === 'control_cancelled' ? 'cancelled' as const : 'active' as const,
          input: 'Find devices',
          result: 'Desk lamp: device-test-123.',
          run: {
            id: 'source-run',
            userId: 'owner',
            conversationId: 'conversation',
            triggerMessageId: 'source-message',
            engineType: 'native' as const,
            status: variant === 'running' ? 'running' as const
              : variant === 'cancelled' ? 'cancelled' as const : 'completed' as const,
            createdAt: new Date(),
            updatedAt: new Date()
          }
        };
        const attempt = s.resolver.resolve(s.session, [task], input, false, false, undefined,
          {
            evidenceId: 'review',
            reviewScope: 'delegated_continuation',
            continuationTaskIds: ['source-task']
          });

        if (variant === 'allowed') {
          assert.equal((await attempt).followUpTaskId, target);
          assert.match(s.provider.getResponse.firstCall.args[0].instructions!, /Caption grouping is not permission/);
        } else
          await assert.rejects(attempt);
      });

    it('permits an already answered continuation without authorizing another action', async () => {
      const input = 'Please include the temperature in Fahrenheit.';
      const s = fixture({
        action: 'none', interpretation: 'conversation', evidenceId: 'review',
        consumedText: input, supportingEvidenceIds: ['review']
      });
      const decision = await s.resolver.resolve(s.session, [{
        taskId: 'weather', taskRevision: 1, input: 'What is the weather?',
        result: 'Cloudy, 40 degrees Fahrenheit.',
        run: {
          id: 'weather-run', userId: 'owner', conversationId: 'conversation',
          triggerMessageId: 'source-message', engineType: 'native', status: 'completed',
          createdAt: new Date(), updatedAt: new Date()
        }
      }], input, false, false, undefined, {
        evidenceId: 'review', reviewScope: 'delegated_continuation', continuationTaskIds: ['weather']
      });

      assert.equal(decision.action, 'none');
      assert.equal(decision.firstToolProposal, undefined);
      assert.equal(decision.taskId, undefined);
      assert.match(s.provider.getResponse.firstCall.args[0].instructions!, /verified result already satisfies/);
    });

    it('binds only an already answered prefix to the completed source and exact revision', async () => {
      const answered = 'Include Fahrenheit.';
      const s = fixture({
        action: 'none', interpretation: 'conversation', evidenceId: 'review',
        taskId: 'weather', baseTaskRevision: 1, consumedText: answered, supportingEvidenceIds: ['review']
      });
      const task = {
        taskId: 'weather', taskRevision: 1, input: 'What is the weather?',
        result: 'Cloudy, 40 degrees Fahrenheit.',
        run: {
          id: 'weather-run', userId: 'owner', conversationId: 'conversation',
          triggerMessageId: 'source-message', engineType: 'native' as const, status: 'completed' as const,
          createdAt: new Date(), updatedAt: new Date()
        }
      };
      const resolve = (changes: Partial<typeof task> = {}, target = 'weather') =>
        s.resolver.resolve(s.session, [{ ...task, ...changes }], answered + ' Calculate 17 times 23.', false, false, undefined, {
          evidenceId: 'review', reviewScope: 'delegated_continuation', continuationTaskIds: [target]
        });
      const decision = await resolve();

      assert.equal(decision.action, 'none');
      assert.equal(decision.taskId, 'weather');
      assert.equal(decision.consumedCharacters, answered.length);
      assert.match(s.provider.getResponse.firstCall.args[0].instructions!, /use none with that taskId and baseTaskRevision/);
      await assert.rejects(resolve({ result: '' }), /requires a completed task result/);
      await assert.rejects(resolve({ taskRevision: 2 }), /Stale voice task proposal/);
      await assert.rejects(resolve({}, 'other'), /Continuation cannot authorize/);
    });

    it('asks for the conflicting spoken value when a repetition cuts off', async () => {
      const input = 'Multiply seventeen sorry nineteen times twenty-three. Nineteen times twenty.';
      const s = fixture({
        action: 'clarify', interpretation: 'identified_request', evidenceId: 'review',
        requestGoal: 'Multiply two numbers', clarification: 'What is the second number?',
        consumedText: input, supportingEvidenceIds: ['review']
      });
      const decision = await s.resolver.resolve(s.session, [], input, false, false, undefined, {
        evidenceId: 'review', reviewScope: 'delegated_request'
      });

      assert.equal(decision.action, 'clarify');
      assert.equal(decision.firstToolProposal, undefined);
      const instructions = s.provider.getResponse.firstCall.args[0].instructions!;
      assert.match(instructions, /clear spoken self-correction/);
      assert.match(instructions, /use clarify and ask only for that value/);
    });

    it('retains a complete dependent outcome while leaving independent requests for ordered review', async () => {
      for (const [input, consumed] of [
        [
          'Find my devices, then turn on the desk lamp using its exact device ID.',
          'Find my devices, then turn on the desk lamp using its exact device ID.'
        ],
        ['Get the weather. Turn on the desk lamp.', 'Get the weather.'],
      ]) {
        const s = fixture({
          action: 'new',
          interpretation: 'identified_request',
          requestGoal: consumed,
          resolvedInstruction: consumed,
          evidenceId: 'review',
          consumedText: consumed,
          supportingEvidenceIds: ['review']
        });

        Object.assign(s.session.identity, {});
        const result = await s.resolver.resolve(s.session, [], input, false, false, undefined,
          { evidenceId: 'review', reviewScope: 'delegated_request' });

        assert.equal(result.resolvedInstruction, consumed);
        assert.equal(result.consumedCharacters, consumed.length);
        assert.equal(s.provider.getResponse.firstCall.args[0].requireCompleteOutput, true);
        assert.equal(s.provider.getResponse.firstCall.args[0].settings, undefined);
      }
    });

    it('preserves distinct canonical messages when a new typed request matches completed work', async () => {
      const input = 'Get the current weather in Monroe, Michigan, in Fahrenheit. Give me the temperature and conditions.';
      const s = fixture({
        action: 'new',
        interpretation: 'identified_request',
        requestGoal: 'Current Monroe weather',
        resolvedInstruction: input,
        evidenceId: 'fresh',
        consumedText: input,
        supportingEvidenceIds: ['fresh']
      });

      Object.assign(s.session.identity, {});
      const completedAt = new Date('2026-09-15T12:00:00Z');
      const task = {
        taskId: 'old-task',
        taskRevision: 1,
        input,
        result: 'It was cloudy and 73.5 degrees Fahrenheit.',
        run: {
          id: 'old-run',
          userId: 'owner',
          conversationId: 'conversation',
          triggerMessageId: 'old-message',
          status: 'completed' as const,
          engineType: 'native' as const,
          createdAt: completedAt,
          updatedAt: completedAt,
          completedAt
        }
      };
      const result = await s.resolver.resolve(s.session, [task], input, false, true, undefined,
        { evidenceId: 'fresh', currentMessageId: 'new-message', reviewScope: 'delegated_request' });

      assert.equal(result.action, 'new');

      const value = s.provider.getResponse.firstCall.args[0].messages[0].content[0];

      assert(value.type === 'text');
      const payload = JSON.parse(value.text);

      assert.equal(payload.coordination.currentMessageId, 'new-message');
      assert.equal(payload.tasks[0].inputMessageId, 'old-message');
      assert.equal(payload.tasks[0].completedAt, completedAt.toISOString());
    });

    it('forwards caller cancellation to the intake model without changing model settings', async () => {
      const s = fixture({ action: 'none' });
      const controller = new AbortController();

      await s.resolver.resolve(s.session, [], 'hello', false, false, controller.signal);

      const options = s.provider.getResponse.firstCall.args[0];

      assert.equal(options.abortSignal?.aborted, false);

      controller.abort();

      assert.equal(options.abortSignal?.aborted, true);
      assert.equal(options.settings, undefined);
    });

    it('validates approval readback clarification separately from task-changing holds', async () => {
      const input = 'Please repeat what needs my approval.';
      const proposal = {
        interpretation: 'identified_request',
        action: 'clarify',
        taskId: 'task',
        baseTaskRevision: 1,
        clarificationKind: 'approval_readback',
        approvalRequestId: 'approval',
        evidenceId: 'source',
        supportingEvidenceIds: ['source'],
        consumedText: input,
        clarification: 'Do you approve this lookup?'
      };
      const s = fixture(proposal);

      const task = {
        taskId: 'task',
        taskRevision: 1,
        input: 'Run a lookup',
        run: null,
        pendingApproval: {
          approvalRequestId: 'approval',
          checkpointId: 'checkpoint',
          status: 'pending' as const,
          createdAt: '',
          summary: 'Run a lookup',
          gatedToolCalls: []
        }
      };
      const evidence = { evidenceId: 'source', pendingRequests: [] };
      const result = await s.resolver.resolve(s.session, [task], input, false, false, undefined, evidence);

      assert.equal(result.clarificationKind, 'approval_readback');
      assert.equal(result.action, 'clarify');

      for (const invalid of [{ approvalRequestId: 'stale' }, { candidateTaskIds: ['task'] }, { clarificationKind: undefined }]) {
        s.provider.getResponse.resolves({
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify({ ...proposal, ...invalid }) }]
        });

        await assert.rejects(
          s.resolver.resolve(s.session, [task], input, false, false, undefined, evidence),
          /readback target|clarification kind/
        );
      }
    });

    it('does not authorize an approval assembled from different canonical messages', async () => {
      const input = 'I approve the\nrequest. You may proceed.';
      const s = fixture({
        action: 'approve',
        taskId: 'task',
        baseTaskRevision: 1,
        approvalRequestId: 'approval',
        interpretation: 'identified_request',
        evidenceId: 'review',
        consumedText: input,
        supportingEvidenceIds: ['review'],
        confirmation: input
      });

      Object.assign(s.session.identity, {});
      const task = {
        taskId: 'task',
        taskRevision: 1,
        run: null,
        input: 'Run a lookup',
        pendingApproval: {
          approvalRequestId: 'approval',
          checkpointId: 'checkpoint',
          status: 'pending' as const,
          createdAt: '',
          summary: 'Run a lookup',
          gatedToolCalls: []
        }
      };
      const result = await s.resolver.resolve(s.session, [task], input, false, false, undefined,
        {
          evidenceId: 'review',
          reviewScope: 'existing_work',
          pendingRequests: [],
          currentMessageId: 'first-message',
          currentDecisionText: 'I approve the'
        });

      assert.equal(result.action, 'clarify');
      assert.equal(result.reason, 'confirmation_mismatch');
      assert.equal(result.clarificationKind, 'approval_readback');
    });

    for (const variant of ['decision', 'ordinary', 'mixed', 'stale', 'missing'] as const)
      it(`keeps the two structured single-offer encodings exclusive (${variant})`, async () => {
        const s = fixture({});
        const input = variant === 'ordinary' ? 'I am only thinking about it.' : 'Yeah.';
        s.provider.supportsStructuredOutput.returns(true);
        s.provider.getResponse.callsFake(async options => {
          assert.equal(options.outputSchema?.name, 'voice_approval_review');
          const ref = /"decisionSource":"([0-9a-f]+)"/.exec(options.instructions ?? '')?.[1];
          assert.ok(ref);
          const schema = options.outputSchema.schema as { properties: { intent: { anyOf: Array<{ required: string[] }> } } };
          const ordinary = Object.fromEntries(schema.properties.intent.anyOf[1].required.map(name => [name, null]));
          Object.assign(ordinary, { action: 'none', interpretation: 'conversation', evidenceId: 'review',
            supportingEvidenceIds: ['review'], consumedText: input });
          const compact = { decision: 'approve', decisionSource: variant === 'stale' ? 'other' : ref };
          const intent = variant === 'ordinary' ? ordinary : variant === 'mixed' ? { ...ordinary, ...compact }
            : variant === 'missing' ? { ...ordinary, evidenceId: null } : compact;

          return { role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ intent }) }] };
        });
        const task = { taskId: 'task', taskRevision: 1, run: null, input: 'Calculate', pendingApproval: {
          approvalRequestId: 'approval', checkpointId: 'checkpoint', status: 'pending' as const,
          createdAt: '', summary: 'Calculate', gatedToolCalls: [] } };
        const result = s.resolver.resolve(s.session, [task], input, false, false, undefined, {
          reviewScope: 'existing_work', evidenceId: 'review', currentMessageId: 'message', currentDecisionText: input,
        });

        if (variant === 'mixed' || variant === 'missing') await assert.rejects(result, /voice_intent_invalid_schema/);
        else if (variant === 'stale') await assert.rejects(result, /voice_decision_source_mismatch/);
        else assert.equal((await result).action, variant === 'ordinary' ? 'none' : 'approve');
        assert.equal(s.provider.getResponse.callCount, 1);
      });

    for (const variant of ['approve', 'reject', 'wrong-source', 'partial', 'held'] as const)
      it(`validates a concise single-offer decision (${variant})`, async () => {
        const input = variant === 'reject' ? 'No, decline the request.' : 'Yes, go ahead.';
        const s = fixture({});
        s.provider.getResponse.callsFake(async options => {
          const reference = /"decisionSource":"([0-9a-f]+)"/.exec(options.instructions ?? '')?.[1];
          if (reference)
            assert.deepEqual(options.messages.at(-1)?.content.at(-1), {
              type: 'text', text: JSON.stringify({ decisionSource: reference }),
            });
          const answer = { decision: variant === 'reject' ? 'reject' : 'approve',
            decisionSource: variant === 'wrong-source' ? 'stale' : reference ?? 'absent' };
          return { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(answer) }] };
        });
        const task = { taskId: 'task', taskRevision: 1, run: null, input: 'Checkout',
          ...(variant === 'held' ? { hold: { id: 'hold', kind: 'review_pending' as const, evidenceId: 'e', question: 'Which item?' } } : {}),
          pendingApproval: { approvalRequestId: 'approval', checkpointId: 'checkpoint', status: 'pending' as const,
            createdAt: '', summary: 'Checkout', gatedToolCalls: [] } };
        const attempt = s.resolver.resolve(s.session, [task], input, false, false, undefined, {
          reviewScope: 'existing_work', evidenceId: 'review', currentMessageId: 'message',
          currentDecisionText: variant === 'partial' ? input + ' if it is free' : input
        });
        if (variant === 'held' || variant === 'partial')
          await assert.rejects(attempt);
        else if (variant === 'approve' || variant === 'reject') {
          const decision = await attempt;
          assert.equal(decision.action, variant);
          assert.equal(decision.approvalRequestId, 'approval');
          assert.equal(decision.confirmation, input);
          assert.deepEqual(decision.supportingEvidenceIds, ['review']);
        } else {
          await assert.rejects(attempt, /voice_decision_source_mismatch/);
        }
      });

    for (const variant of ['delegated', 'existing', 'partial', 'multiple offers', 'multiple calls', 'partial consumption'] as const)
      it(`binds corrected receipt arguments only to the complete single pending call (${variant})`, async () => {
        const input = 'Change 33 to 23. Multiply 17 by 23 instead.';
        const args = '{"left":17,"right":23,"operation":"multiply"}';
        const s = fixture({ action: 'correct', interpretation: 'identified_request', taskId: 'task', baseTaskRevision: 1,
          evidenceId: 'review', supportingEvidenceIds: ['review'], resolvedInstruction: 'Multiply 17 by 23.',
          consumedText: variant === 'partial consumption' ? 'Change 33 to 23.' : input, correctedReceiptArguments: args });
        const call = { providerCallId: 'call', toolName: 'calculator', summary: 'Multiply 17 by 33' };
        const task = { taskId: 'task', taskRevision: 1, run: null, input: 'Multiply 17 by 33.', pendingApproval: {
          approvalRequestId: 'offer', checkpointId: 'cp', status: 'pending' as const, summary: call.summary, createdAt: '',
          gatedToolCalls: variant === 'multiple calls' ? [call, { ...call, providerCallId: 'second' }] : [call] } };
        const tasks = variant === 'multiple offers' ? [task, { ...task, taskId: 'other' }] : [task];
        const intent = await s.resolver.resolve(s.session, tasks, input, false, false, undefined, {
          reviewScope: variant === 'existing' ? 'existing_work' : 'delegated_request',
          evidenceId: 'review', currentMessageId: 'message', currentDecisionText: variant === 'partial' ? input + ' Then explain.' : input
        });

        assert.equal(intent.action, 'correct');
        assert.equal(intent.correctedReceiptArguments, ['delegated', 'existing'].includes(variant) ? args : undefined);
        assert.equal(intent.approvalRequestId, undefined);
        const instructions = s.provider.getResponse.lastCall.args[0].instructions ?? '';
        assert.equal(instructions.includes('decisionSource'), variant === 'existing');
        assert.equal(instructions.includes('For a correction to the one pending tool'),
          ['delegated', 'existing', 'partial consumption'].includes(variant));
      });

    for (const action of ['none', 'pending', 'new', 'targeted pending', 'hold', 'invalid correction', 'freeform'] as const)
      it(`classifies a delivered answer without starting unrelated work (${action})`, async () => {
        const s = fixture({});
        s.provider.supportsStructuredOutput.returns(action !== 'freeform');
        const input = action === 'none' ? 'Which installer check did you say was next?'
          : action === 'new' ? 'Actually, search only for yesterday’s Android discussion.' : 'Actually, change that to';
        const task = { taskId: 'task', taskRevision: 1, input: 'Check our earlier chats.', result: 'Verify the signature.',
          run: { id: 'run', userId: 'owner', conversationId: 'conversation', triggerMessageId: 'first',
            status: 'completed' as const, engineType: 'native' as const, createdAt: new Date(), updatedAt: new Date() } };
        s.provider.getResponse.callsFake(options => {
          assert.equal(options.outputSchema?.name, action === 'freeform' ? undefined : 'voice_readback_review');
          assert.match(options.instructions ?? '', /repeat or select part of the result/);
          assert.doesNotMatch(JSON.stringify([options.outputSchema, options.messages, options.instructions]), /resolvesHoldId|approvalRequestId/);
          const intent = action === 'new' || action === 'invalid correction'
            ? { action: 'new', evidenceId: 'review', supportingEvidenceIds: ['review'], consumedText: input,
              followUpTaskId: action === 'new' ? 'task' : 'another', requestGoal: input, resolvedInstruction: input }
            : { action: action === 'none' || action === 'hold' || action === 'freeform' ? 'none' : 'pending',
              ...(action === 'hold' ? { resolvesHoldId: 'invented' } : {}),
              ...(action === 'targeted pending' ? { taskId: 'task', baseTaskRevision: 1 } : {}) };
          return Promise.resolve({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ intent }) }] });
        });
        const review = s.resolver.resolve(s.session, [task], input, false, false, undefined, {
          evidenceId: 'review', reviewScope: 'delegated_continuation', readbackCorrection: true,
          continuationTaskIds: ['task'], currentMessageId: 'current', currentDecisionText: input
        });
        if (action === 'targeted pending' || action === 'hold') return assert.rejects(review, /voice_intent_invalid_schema/);
        if (action === 'invalid correction') return assert.rejects(review, /Invalid completed task follow-up/);

        const result = await review;
        assert.equal(result.action, action === 'freeform' ? 'none' : action);
        assert.equal(result.followUpTaskId, action === 'new' ? 'task' : undefined);
      });

    for (const mode of ['receipt', 'further work', 'compact consent'] as const)
      it(`requires the ordinary proposal in a structured delegated correction (${mode})`, async () => {
        const s = fixture({});
        s.provider.supportsStructuredOutput.returns(true);
        const input = mode === 'further work' ? 'Use 23 instead, then explain the calculation.' : 'Use 23 instead of 33.';
        const args = '{"left":17,"right":23,"operation":"multiply"}';
        s.provider.getResponse.callsFake(options => {
          assert.equal(options.outputSchema?.name, 'voice_correction_review');
          const schema = options.outputSchema.schema as { properties: { intent: { required: string[] } } };
          assert(schema.properties.intent.required.includes('correctedReceiptArguments'));
          const fields = Object.fromEntries(schema.properties.intent.required.map(name => [name, null]));
          const intent = mode === 'compact consent' ? { decision: 'approve', decisionSource: 'wrong-route' }
            : { ...fields, action: 'correct', interpretation: 'identified_request', evidenceId: 'review',
              supportingEvidenceIds: ['review'], taskId: 'task', baseTaskRevision: 1, consumedText: input,
              resolvedInstruction: input, correctedReceiptArguments: mode === 'receipt' ? args : null };

          return Promise.resolve({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ intent }) }] });
        });
        const call = { providerCallId: 'call', toolName: 'calculator', summary: 'Multiply 17 by 33' };
        const task = { taskId: 'task', taskRevision: 1, run: null, input: call.summary, pendingApproval: {
          approvalRequestId: 'offer', checkpointId: 'cp', status: 'pending' as const, createdAt: '', summary: call.summary, gatedToolCalls: [call] } };
        const attempt = s.resolver.resolve(s.session, [task], input, false, false, undefined, {
          reviewScope: 'delegated_request', evidenceId: 'review', currentMessageId: 'current', currentDecisionText: input });
        if (mode === 'compact consent') return assert.rejects(attempt, /voice_intent_invalid_schema/);

        const intent = await attempt;
        assert.equal(intent.action, 'correct');
        assert.equal(intent.correctedReceiptArguments, mode === 'receipt' ? args : undefined);
        assert.equal(intent.approvalRequestId, undefined);
      });

    it('exposes the immediate spoken readback only for a matching uninterrupted current turn', async () => {
      const s = fixture({ action: 'none', interpretation: 'conversation', evidenceId: 'e',
        supportingEvidenceIds: ['e'], consumedText: 'Yeah.' });
      const task = { taskId: 't', taskRevision: 1, run: null, input: 'Calculator', pendingApproval: {
        approvalRequestId: 'a', checkpointId: 'cp', status: 'pending' as const, createdAt: '', summary: 'Calculate',
        gatedToolCalls: [{ providerCallId: 'call', toolName: 'calculate', summary: 'Multiply 17 by 23' }] } };
      const question = { id: 'q', sessionId: 'session', messageId: 'question', speaker: 'assistant' as const,
        index: 0, revision: 1, epoch: 1, startMs: 10, endMs: 60, partial: true, text: 'May I multiply seventeen by twenty-three?' };
      const reply = { ...question, speaker: 'user' as const, messageId: 'reply', index: 1, startMs: 61, endMs: 80, text: 'Yeah.' };
      const evidence = { reviewScope: 'existing_work' as const, evidenceId: 'e',
        currentMessageId: 'reply', currentDecisionText: 'Yeah.' };

      for (const [prior, expected] of [[question, true], [{ ...question, endMs: 65 }, false],
        [{ ...question, epoch: 0 }, false]] as const) {
        const laterAck = { ...question, index: 2, startMs: 81, endMs: 90, text: 'I heard you.' };
        s.session.entries = () => [prior, reply, laterAck];
        await s.resolver.resolve(s.session, [task], 'Yeah.', false, false, undefined, evidence);
        const messages = s.provider.getResponse.lastCall.args[0].messages;
        assert.equal(messages.some(message => message.content.some(item => item.type === 'text'
          && item.text.includes('"precedingApprovalQuestion":'))), expected);
      }
    });

    it('rejects a decision reference replayed after a caption or offer changes', async () => {
      const s = fixture({});
      let firstReference: string | undefined;
      s.provider.getResponse.callsFake(async options => {
        firstReference ??= /"decisionSource":"([0-9a-f]+)"/.exec(options.instructions ?? '')?.[1];
        return { role: 'assistant', content: [{ type: 'text', text: JSON.stringify({
          decision: 'approve', decisionSource: firstReference
        }) }] };
      });
      const task = { taskId: 'task', taskRevision: 1, run: null, input: 'Checkout', pendingApproval: {
        approvalRequestId: 'approval', checkpointId: 'checkpoint', status: 'pending' as const,
        createdAt: '', summary: 'Checkout one item', gatedToolCalls: []
      } };
      const decide = (input: string) => s.resolver.resolve(s.session, [task], input, false, false, undefined, {
        reviewScope: 'existing_work', evidenceId: 'review', currentMessageId: 'utterance', currentDecisionText: input
      });
      assert.equal((await decide(' Yes, go ahead')).confirmation, 'Yes, go ahead');
      await assert.rejects(decide(' Yes, go ahead only if it is free'), /voice_decision_source_mismatch/);
      task.pendingApproval = { ...task.pendingApproval, summary: 'Checkout two items' };
      await assert.rejects(decide(' Yes, go ahead'), /voice_decision_source_mismatch/);
    });

    it('uses a retained spoken fragment as evidence for an existing task decision without making it the action target', async () => {
      const input = ' approve the pending request.';
      const s = fixture({
        interpretation: 'identified_request',
        action: 'approve',
        taskId: 'task',
        baseTaskRevision: 1,
        approvalRequestId: 'approval',
        sourceRequestTarget: { requestId: 'fragment', expectedRevision: 1 },
        evidenceId: 'suffix',
        supportingEvidenceIds: ['prefix', 'suffix'],
        consumedText: input,
        confirmation: 'I' + input
      });

      const fragment = {
        id: 'fragment',
        revision: 1,
        state: 'collecting' as const,
        summary: 'I',
        lastReviewedInputRevision: 2,
        otherPendingRequests: 0,
        evidence: [
          {
            id: 'prefix',
            messageId: 'speech',
            contextRevision: 2,
            text: 'I',
            mediaIds: [],
            replaced: false,
            requiresRestatement: false
          }
        ]
      };
      const tasks = [
        {
          taskId: 'task',
          taskRevision: 1,
          run: null,
          input: 'Run the calculator',
          pendingApproval: {
            approvalRequestId: 'approval',
            checkpointId: 'checkpoint',
            status: 'pending' as const,
            createdAt: '',
            summary: 'Calculator',
            gatedToolCalls: []
          }
        }
      ];
      const evidence = {
        evidenceId: 'suffix',
        currentMessageId: 'speech',
        currentDecisionText: 'I' + input,
        pendingRequests: [fragment]
      };
      const result = await s.resolver.resolve(s.session, tasks, input, false, false, undefined, evidence);

      assert.equal(result.action, 'approve');
      assert.equal(result.requestTarget, undefined);
      assert.equal(result.sourceRequestTarget?.requestId, 'fragment');
      await assert.rejects(
        s.resolver.resolve(s.session, tasks, input, false, false, undefined,
          { ...evidence, currentMessageId: 'later-user-turn' }),
        /current user message/
      );
      await assert.rejects(
        s.resolver.resolve(s.session, tasks, input, false, false, undefined,
          {
            ...evidence,
            requestAnswerTarget: { requestId: 'fragment', expectedRevision: 1, questionId: 'question' }
          }),
        /Addressed answer|source request/
      );
    });

    it('uses retained request evidence and validates a complete instruction independently from the consumed suffix', async () => {
      const proposal = {
        interpretation: 'identified_request',
        action: 'new',
        requestTarget: { requestId: 'request', expectedRevision: 2 },
        evidenceId: 'suffix',
        consumedText: ', Michigan.',
        supportingEvidenceIds: ['original', 'suffix'],
        resolvedInstruction: 'Get current weather for Monroe, Michigan.'
      };
      const s = fixture(proposal);

      const request = {
        id: 'request',
        revision: 2,
        state: 'awaiting_clarification' as const,
        summary: 'Weather for Monroe',
        otherPendingRequests: 0,
        question: { id: 'question', text: 'Which state?' },
        lastReviewedInputRevision: 1,
        evidence: [
          {
            id: 'original',
            messageId: 'original',
            contextRevision: 1,
            text: 'Get current weather for Monroe',
            mediaIds: [],
            replaced: false,
            requiresRestatement: false
          }
        ]
      };
      const resolved = await s.resolver.resolve(s.session, [], ', Michigan. Here is my story.', false, false, undefined,
        { evidenceId: 'suffix', pendingRequests: [request] });

      assert.equal(resolved.resolvedInstruction, proposal.resolvedInstruction);
      assert.equal(resolved.consumedCharacters, ', Michigan.'.length);

      const content = s.provider.getResponse.firstCall.args[0].messages[0].content[0];

      assert(content.type === 'text');

      assert.equal(JSON.parse(content.text).coordination.pendingRequests[0].evidence[0].text, request.evidence[0].text);

      request.revision++;

      await assert.rejects(
        s.resolver.resolve(s.session, [], ', Michigan.', false, false, undefined, { evidenceId: 'suffix', pendingRequests: [request] }),
        /target/
      );
    });

    for (const action of ['approve', 'reject'] as const) {
      it(`keeps ${action} independent of an existing task hold`, async () => {
        const input = action === 'reject' ? 'Reject the pending request Do not execute it' : 'I approve the pending request.';
        const proposal = {
          action,
          taskId: 'task',
          baseTaskRevision: 1,
          approvalRequestId: 'approval',
          confirmation: input,
          evidenceId: 'decision',
          consumedText: input,
          supportingEvidenceIds: ['decision'],
          interpretation: 'identified_request'
        };
        const s = fixture(proposal);

        Object.assign(s.session.identity, {});
        const hold = { id: 'hold', evidenceId: 'earlier', question: 'Which location?' };
        const task = {
          taskId: 'task',
          taskRevision: 1,
          input: 'Read the verification code',
          run: null,
          holds: [hold],
          pendingApproval: {
            approvalRequestId: 'approval',
            checkpointId: 'checkpoint',
            status: 'pending' as const,
            createdAt: '',
            summary: 'Read the code',
            gatedToolCalls: []
          }
        };
        const evidence = {
          evidenceId: 'decision',
          reviewScope: 'existing_work' as const,
          pendingRequests: [],
          currentDecisionText: input
        };
        const result = await s.resolver.resolve(s.session, [task], input, false, false, undefined, evidence);

        assert.equal(result.action, action);
        assert.equal(result.resolvesHoldId, undefined);
        assert.deepEqual(task.holds, [hold]);
        assert.match(s.provider.getResponse.firstCall.args[0].instructions!, /An approvalRequestId is never a hold ID/);

        for (const resolvesHoldId of ['hold', 'approval']) {
          s.provider.getResponse.resolves({
            role: 'assistant',
            content: [{ type: 'text', text: JSON.stringify({ ...proposal, resolvesHoldId }) }]
          });

          await assert.rejects(
            s.resolver.resolve(s.session, [task], input, false, false, undefined, evidence),
            /Invalid voice hold resolution/
          );
        }
      });
    }

    for (const action of ['continue', 'correct', 'cancel'] as const) {
      it(`accepts ${action} against the identified current hold without changing task authority itself`, async () => {
        const input = 'Use Toledo instead.';
        const s = fixture({
          interpretation: 'identified_request',
          action,
          taskId: 'task',
          baseTaskRevision: 3,
          evidenceId: 'evidence',
          supportingEvidenceIds: ['evidence'],
          ...(action === 'correct' ? { resolvedInstruction: 'Get the weather in Toledo.' } : {}),
          consumedText: input,
          resolvesHoldId: 'hold'
        });
        const task = {
          taskId: 'task',
          taskRevision: 3,
          run: null,
          input: 'Weather in Monroe',
          hold: { id: 'hold', evidenceId: 'earlier', question: 'Which city?' }
        };
        const result = await s.resolver.resolve(s.session, [task], input, false, false, undefined, { evidenceId: 'evidence' });

        assert.equal(result.action, action);
        assert.equal(result.resolvesHoldId, 'hold');
        assert.equal(result.consumedCharacters, input.length);
        assert.equal(task.taskRevision, 3);
      });
    }

    for (const invalid of ['unrelated-hold-clear', 'wrong-hold', 'stale-version', 'wrong-evidence', 'rewritten-input'] as const) {
      it(`rejects ${invalid} in a captured semantic proposal`, async () => {
        const proposal = {
          interpretation: 'identified_request',
          action: 'continue',
          taskId: 'task',
          baseTaskRevision: 3,
          evidenceId: 'evidence',
          consumedText: 'Continue.',
          resolvesHoldId: 'hold'
        };

        if (invalid === 'unrelated-hold-clear')
          proposal.action = 'none';

        if (invalid === 'wrong-hold')
          proposal.resolvesHoldId = 'another';

        if (invalid === 'stale-version')
          proposal.baseTaskRevision = 2;

        if (invalid === 'wrong-evidence')
          proposal.evidenceId = 'old';

        if (invalid === 'rewritten-input')
          proposal.consumedText = 'Proceed.';

        const s = fixture(proposal);

        await assert.rejects(s.resolver.resolve(s.session, [
          {
            taskId: 'task',
            taskRevision: 3,
            run: null,
            input: 'Weather',
            hold: { id: 'hold', evidenceId: 'earlier', question: 'Continue?' }
          }
        ], 'Continue.', false, false, undefined, { evidenceId: 'evidence' }));
      });
    }

    it('keeps task/hold identities separate from request supporting evidence', async () => {
      const input = 'Continue unchanged.';
      const proposal = {
        interpretation: 'identified_request',
        action: 'continue',
        taskId: 'task',
        baseTaskRevision: 1,
        resolvesHoldId: 'hold',
        evidenceId: 'answer',
        consumedText: input,
        supportingEvidenceIds: ['answer']
      };
      const s = fixture(proposal);

      const task = {
        taskId: 'task',
        taskRevision: 1,
        run: null,
        input: 'Weather',
        hold: { id: 'hold', evidenceId: 'earlier', question: 'Continue unchanged?' }
      };
      const evidence = {
        evidenceId: 'answer',
        pendingRequests: [],
        clarificationTarget: { taskId: 'task', holdId: 'hold' }
      };

      assert.equal(
        (await s.resolver.resolve(s.session, [task], input, false, true, undefined, evidence)).resolvesHoldId,
        'hold'
      );

      s.provider.getResponse.resolves({
        role: 'assistant',
        content: [{ type: 'text', text: JSON.stringify({ ...proposal, supportingEvidenceIds: ['answer', 'hold'] }) }]
      });

      await assert.rejects(s.resolver.resolve(s.session, [task], input, false, true, undefined, evidence), /supporting evidence/);
    });

    it('uses saved context only for a separate tool-free reply and never passes it to the intent classifier', async () => {
      const s = fixture({action: 'none', spokenReply: 'I do not know.'});
      s.provider.supportsToolFreeCompletion.returns(true);
      const memory = sandbox.createStubInstance(MemoryContextAppServiceImpl);
      memory.composeInstructions.resolves('Reference data for this reply <memory>Gardenia</memory>');
      const scopes = sandbox.createStubInstance(ContextScopeResolverImpl);
      scopes.resolve.resolves(PERSONAL_CONTEXT_SCOPE);
      const resolver = new VoiceTaskIntentResolver(s.registry, s.conversations, s.text, s.instructions, s.logger, undefined, memory, scopes);
      s.provider.getResponse.onSecondCall().resolves({ role:'assistant', content:[{type:'text',text:'Gardenia.'}] });
      const intent = await resolver.resolve(s.session, [], 'What did I name my telescope?', false, true);
      assert.equal(intent.spokenReply, 'Gardenia.');
      assert(!JSON.stringify(s.provider.getResponse.firstCall.args[0]).includes('Gardenia'));
      assert(JSON.stringify(s.provider.getResponse.secondCall.args[0].messages).includes('Gardenia'));
      assert(!JSON.stringify(s.provider.getResponse.secondCall.args[0].messages).includes('I do not know.'));
      assert.equal(s.provider.getResponse.secondCall.args[0].messages.at(-1)?.content[0].type, 'text');
      assert.deepEqual(s.provider.getResponse.secondCall.args[0].tools, []);
      scopes.resolve.resolves({ ...PERSONAL_CONTEXT_SCOPE, fresh: true });
      s.provider.getResponse.resetHistory();
      memory.composeInstructions.resetHistory();
      await resolver.resolve(s.session, [], 'What did I name my telescope?', false, true);
      sinon.assert.calledOnce(s.provider.getResponse);
      sinon.assert.notCalled(memory.composeInstructions);
    });
    it('includes typed input before spoken transcript and reuses one reasoning request for an ordinary reply', async () => {
      const s = fixture({ action: 'none', spokenReply: 'You are welcome!' });
      const intent = await s.resolver.resolve(s.session, [], 'thank youu', false, true);

      assert.equal(intent.spokenReply, 'You are welcome!');
      sinon.assert.calledOnce(s.provider.getResponse);

      const options = s.provider.getResponse.firstCall.args[0];

      assert.equal(options.model, 'openai/reasoning-model');
      assert.deepEqual(options.tools, []);

      const content = options.messages[0].content[0];

      assert.equal(content.type, 'text');

      if (content.type !== 'text')
        throw new Error('Expected text context');

      assert.match(options.instructions ?? '', /plain spoken words/);
      assert.equal(JSON.parse(content.text).currentInput, 'thank youu');
      assert.equal(JSON.parse(content.text).inputMode, 'typed');
    });

    it('does not produce an extra conversational reply for spoken input or task work', async () => {
      const s = fixture({
        action: 'new',
        interpretation: 'identified_request',
        requestGoal: 'Read the supplied image',
        resolvedInstruction: 'Read the supplied image',
        spokenReply: 'Unverified completion'
      });

      assert.equal((await s.resolver.resolve(s.session, [], 'Read this image', true, true)).spokenReply, undefined);

      s.provider.getResponse.resolves({
        role: 'assistant',
        content: [{ type: 'text', text: '{"action":"none","spokenReply":"Duplicate"}' }]
      });

      assert.equal((await s.resolver.resolve(s.session, [], 'Thanks')).spokenReply, undefined);
    });

    it('rejects missing typed replies instead of silently marking their input complete', async () => {
      const s = fixture({ action: 'none' });

      await assert.rejects(s.resolver.resolve(s.session, [], 'Thanks', false, true), /requires a spoken reply/);
    });

    it('binds a decision to the exact pending task and the entire current user input', async () => {
      const input = 'I give you permission to approve it';
      const s = fixture({
        action: 'approve',
        taskId: 'task',
        approvalRequestId: 'approval',
        confirmation: input
      });
      const task = {
        taskId: 'task',
        run: null,
        input: 'Use calculator',
        pendingApproval: {
          approvalRequestId: 'approval',
          checkpointId: 'checkpoint',
          status: 'pending' as const,
          summary: 'Multiply 37 by 64',
          createdAt: '',
          gatedToolCalls: []
        }
      };

      assert.equal((await s.resolver.resolve(s.session, [task], input)).action, 'approve');

      const mismatch = await s.resolver.resolve(s.session, [task], 'I give you permission to approve it, actually no');

      assert.equal(mismatch.action, 'clarify');
      assert.equal(mismatch.classifiedAction, 'approve');
      assert.equal(mismatch.reason, 'confirmation_mismatch');

      task.pendingApproval.approvalRequestId = 'replacement';

      assert.equal((await s.resolver.resolve(s.session, [task], input)).reason, 'request_mismatch');
    });

    it('retains bounded clarification reasons but discards arbitrary diagnostic text', async () => {
      const s = fixture({
        action: 'clarify',
        interpretation: 'identified_request',
        requestGoal: 'Clarify calculator approval',
        reason: 'incomplete_approval_readback',
        clarification: 'Approve multiplying 37 by 64?'
      });

      assert.equal((await s.resolver.resolve(s.session, [], 'I approve')).reason, 'incomplete_approval_readback');

      s.provider.getResponse.resolves({
        role: 'assistant',
        content: [{ type: 'text', text: JSON.stringify({ action: 'none', reason: 'PRIVATE_TRANSCRIPT_CONTENT' }) }]
      });

      assert.equal((await s.resolver.resolve(s.session, [], 'hello')).reason, 'classified');
    });

    it('represents ambiguity between two child approvals as a no-consent selection question', async () => {
      const input = 'I am unsure whether I mean Alpha or Beta. Ask me which child I mean; this is not consent.';
      const proposal = {
        action: 'clarify',
        taskId: 'parent-task',
        baseTaskRevision: 2,
        clarificationKind: 'approval_selection',
        reason: 'ambiguous_approval_target',
        evidenceId: 'selection',
        consumedText: input,
        supportingEvidenceIds: ['selection'],
        interpretation: 'identified_request',
        clarification: 'Which pending calculator action do you mean, Alpha or Beta?'
      };
      const s = fixture(proposal);
      const pending = (id: string) => ({
        approvalRequestId: id,
        checkpointId: id,
        status: 'pending' as const,
        summary: 'Multiply',
        createdAt: '',
        gatedToolCalls: []
      });
      const child = (id: string) => ({
        target: {
          runId: id,
          parentRunId: 'parent',
          rootRunId: 'parent',
          subagentId: id,
          conversationId: id,
          admissionSequence: 1
        },
        workerName: id,
        approval: pending(id)
      });
      const task = {
        taskId: 'parent-task',
        taskRevision: 2,
        run: null,
        input: 'Delegate calculations',
        childPendingApprovals: [child('alpha'), child('beta')],
        childApprovalsOmitted: false
      };
      const evidence = { evidenceId: 'selection', pendingRequests: [] };
      const result = await s.resolver.resolve(s.session, [task], input, false, false, undefined, evidence);

      assert.equal(result.action, 'clarify');
      assert.equal(result.clarificationKind, 'approval_selection');
      assert.equal(result.approvalRequestId, undefined);
      assert.equal(result.reason, 'ambiguous_approval_target');
      assert.match(s.provider.getResponse.firstCall.args[0].instructions!, /approval_selection/);
      assert.equal((await s.resolver.resolve(s.session, [task], input)).clarificationKind, 'approval_selection');
      assert.equal((await s.resolver.resolve(s.session, [{
        ...task, pendingApproval: pending('own'),
        childPendingApprovals: [child('alpha')]
      }], input, false, false, undefined, evidence)).clarificationKind, 'approval_selection');

      for (const invalid of [
        { approvalRequestId: 'alpha' }, { confirmation: input }, { candidateTaskIds: ['parent-task'] }, { resolvesHoldId: 'hold' },
        { requestTarget: { requestId: 'source', expectedRevision: 1 } }, { sourceRequestTarget: { requestId: 'source', expectedRevision: 1 } },
        { action: 'approve' }, { action: 'reject' }, { reason: 'explicit_decision' }, { taskId: 'unknown' }, { baseTaskRevision: 1 },
        { followUpTaskId: 'parent-task' }, { resolvedInstruction: 'Execute Alpha' }, { clarification: '' },
      ]) {
        s.provider.getResponse.resolves({
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify({ ...proposal, ...invalid }) }]
        });
        await assert.rejects(s.resolver.resolve(s.session, [task], input, false, false, undefined, evidence));
      }

      s.provider.getResponse.resolves({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify(proposal) }] });

      for (const unavailable of [
        { ...task, childPendingApprovals: [child('alpha')] },
        { ...task, childPendingApprovals: [child('alpha'), child('alpha')] },
        {
          ...task,
          childPendingApprovals: [child('alpha'), { ...child('beta'), approval: { ...pending('beta'), status: 'approved' as const } }]
        },
        { ...task, childApprovalsOmitted: true }
      ])
        await assert.rejects(s.resolver.resolve(s.session, [unavailable], input, false, false, undefined, evidence));

      await assert.rejects(s.resolver.resolve(s.session, [task], input, false, false, undefined,
        { ...evidence, clarificationTarget: { taskId: 'parent-task', holdId: 'independent' } }));

      const exactReadback = { ...proposal, clarificationKind: 'approval_readback' };

      s.provider.getResponse.resolves({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify(exactReadback) }] });
      await assert.rejects(s.resolver.resolve(s.session, [task], input, false, false, undefined, evidence), /Invalid approval readback target/);
    });

    for (const action of ['approve', 'reject'] as const)
      it(`selects the exact child ${action} from multiple own and sibling requests`, async () => {
        const input = `${action} the second calculator request`;
        const s = fixture({ action, taskId: 'parent-task', approvalRequestId: 'second', confirmation: input });
        const pending = (id: string) => ({
          approvalRequestId: id,
          checkpointId: id,
          status: 'pending' as const,
          summary: 'Multiply',
          createdAt: '',
          gatedToolCalls: []
        });
        const child = (id: string) => ({
          target: {
            runId: id,
            parentRunId: 'parent',
            rootRunId: 'parent',
            subagentId: id,
            conversationId: id,
            admissionSequence: 1
          },
          workerName: id,
          approval: pending(id)
        });
        const task = {
          taskId: 'parent-task',
          run: null,
          input: 'Delegate calculations',
          pendingApproval: pending('own'),
          childPendingApprovals: [child('first'), child('second')]
        };

        assert.equal((await s.resolver.resolve(s.session, [task], input)).action, action);
        assert.match(s.provider.getResponse.firstCall.args[0].instructions!, /never choose the first or latest sibling request/);
        task.childPendingApprovals[1].approval.approvalRequestId = 'changed';
        assert.equal((await s.resolver.resolve(s.session, [task], input)).reason, 'request_mismatch');
        task.childPendingApprovals[0].approval.approvalRequestId = 'second';
        task.childPendingApprovals[1].approval.approvalRequestId = 'second';
        assert.equal((await s.resolver.resolve(s.session, [task], input)).action, 'clarify');
      });
  });
