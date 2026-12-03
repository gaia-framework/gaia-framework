import { createRunExecutionSession } from '../runs/RunExecutionSession.test.fixture.js';
import { personalContextScopes } from '../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { LLMExecutionServiceImpl } from './LLMExecutionServiceImpl.js';
import { LLMProviderRegistryImpl } from '../../../infrastructure/ai/llm/LLMProviderRegistryImpl.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import type { LLMProvider, LLMResponseOptions } from '../../ports/ai/llm/LLMProvider.js';
import type { LLMExecutionRequest } from '../../params/chat/LLMExecutionRequest.js';
import type { LLMExecutionEvent } from '../../models/messages/MessageEvent.js';
import type { Message, MessageContentInput } from '../../models/messages/Message.js';
import type { WebAuditVerifierConfiguration } from '../../models/web/WebCapture.js';
import type { WebFinalCandidateReview, WebRetrievalService } from '../../ports/services/WebRetrievalService.js';
import type { RunExecutionSession } from '../runs/RunExecutionSession.js';
import { ToolRoundBudget } from '../runs/ToolRoundBudget.js';
import { createAIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import { WebRetrievalError } from '../../errors/WebRetrievalError.js';
import { OperationCancelledError } from '../../errors/OperationCancelledError.js';

type Mode = 'response' | 'events' | 'stream';
interface AuditPayload {
  requestSpans: { requestSpanId: string; text: string; active: boolean }[];
  draftSpans?: { id: string; text: string }[];
  evidenceSpans?: { id: string; text: string; sourceKey?: string; sourceRef?: string }[];
  evidenceSources?: { sourceKey: string; sourceRef: string; url: string }[];
}
const payload = (options: LLMResponseOptions): AuditPayload => JSON.parse(options.messages[0].content
  .flatMap(item => item.type === 'text' ? [item.text] : []).join(''));
const message = (text: string): Message<MessageContentInput> => ({ id: 'original', role: 'assistant', content: [
  { type: 'reasoning_text', text: 'Original visible reasoning.' }, { type: 'text', text },
] });
const response = (decision: object, options: LLMResponseOptions) =>
  message(JSON.stringify(options.outputSchema ? { decision } : decision));
const request: LLMExecutionRequest = { model: 'fixture/main', userId: 'owner', runId: 'run', leaseOwnerId: 'lease',
  conversationId: 'conversation', tools: [{ name: 'web' }], instructions: 'Original persona.',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Explain the shown method and cite its actual source.' }] }],
  settings: { maxTokens: 1024, reasoningEffort: 'minimal', temperature: 0.7, topP: 0.9, frequencyPenalty: 0.2 } };
const verifier: WebAuditVerifierConfiguration = { model: 'audit/verifier', maxTokens: 8192, reasoningEffort: 'high' };

interface FixtureState {
  answer: string;
  kind: 'final' | 'limitation';
  requestRole: 'other' | 'article_publication';
  rejectText: string;
  remaining: number;
  nativeDraft: string;
}

function fixture(mode: Mode, configuration?: WebAuditVerifierConfiguration) {
  const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
  const logger = sinon.createStubInstance(WinstonLoggerService);
  const state: FixtureState = { answer: 'The method creates a new array from callback results.', kind: 'final',
    requestRole: 'other', rejectText: '', remaining: 2, nativeDraft: 'Native unverified draft.' };
  const context: WebFinalCandidateReview = { unobservedUrls: [], searches: [], sources: [],
    ...(configuration ? { auditVerifier: configuration } : {}), evidence: [{ sourceRef: 'source',
      url: 'https://example.org/method', observedKind: 'extracted_page', content: state.answer }] };
  const prepare = sinon.stub().resolves(context);
  const mechanical = sinon.stub().resolves(undefined);
  const synthesis = sinon.stub().callsFake((options: LLMResponseOptions) => response({ kind: state.kind,
    requestEvidence: Object.fromEntries(payload(options).requestSpans.map(span => [span.requestSpanId, state.requestRole])),
    answer: state.answer, citations: [{ sourceRef: 'source' }] }, options));
  const audit = sinon.stub().callsFake((options: LLMResponseOptions) => auditResponse(options, state));
  const executions: LLMResponseOptions[] = [];
  const decisions: { kind: string }[] = [];
  const native = async (options: LLMResponseOptions) => {
    executions.push(options);

    const session = options.toolExecutionContext?.executionSession;

    if (session) await session.prepareRequest({ provider: 'openai_responses', model: options.model, codecVersion: 1 }, options.messages);

    assert(options.beforeFinalCandidate);

    for (let remaining = state.remaining; remaining >= 0; remaining--) {
      const decision = await options.beforeFinalCandidate(message(state.nativeDraft), remaining);

      decisions.push(decision);

      if (decision.kind === 'final') return decision.message;
    }

    throw new Error('Original native allowance exhausted');
  };
  const mainResponse = sinon.stub().callsFake(async (options: LLMResponseOptions) => {
    if (options.beforeFinalCandidate) return native(options);

    if (options.tools?.length) {
      executions.push(options);

      return message(state.answer);
    }

    return payload(options).draftSpans ? audit(options) : synthesis(options);
  });
  const main: LLMProvider = { id: 'fixture', getResponse: mainResponse, getModels: async () => [],
    isValidModel: async () => true, supportsToolFreeCompletion: () => true, supportsFinalCandidatePolicy: () => true,
    supportsBoundedSubagentExecution: () => true };
  const auditResponseCall = sinon.stub().callsFake((options: LLMResponseOptions) => audit(options));
  const validateSettings = sinon.stub().resolves();
  const selected: LLMProvider = { id: 'audit', getResponse: auditResponseCall, validateSettings, getModels: async () => [],
    isValidModel: async () => true, supportsToolFreeCompletion: () => true, supportsStructuredOutput: () => true,
    supportsBoundedSubagentExecution: () => true };
  const events = async function* (options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    yield { event: 'message.delta', delta: 'Never publish this unverified draft.' };

    if (options.beforeFinalCandidate) yield { event: 'message.completed', message: await native(options) };
    else {
      executions.push(options);
      yield { event: 'message.completed', message: message(state.answer) };
    }
  };

  if (mode === 'events') main.getResponseEvents = events;

  if (mode === 'stream') main.getResponseStream = events;

  registry.getLlmProviderForModel.withArgs(request.model).resolves(main);
  registry.getLlmProviderForModel.withArgs(verifier.model).resolves(selected);

  const policy: { enabled: boolean; auditVerifier?: WebAuditVerifierConfiguration } = { enabled: true };
  const web = { snapshotPolicy: () => policy, prepareFinalCandidateReview: prepare,
    prepareCitationCorrection: mechanical } as unknown as WebRetrievalService;
  const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      web,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

  return { registry, main, selected, mainResponse, auditResponseCall, validateSettings, prepare, mechanical, synthesis, audit,
    state, context, service, executions, decisions, policy, web };
}

function auditResponse(options: LLMResponseOptions, state: FixtureState) {
  const data = payload(options);

  assert(data.draftSpans && data.evidenceSpans);

  const claims = data.draftSpans.map(span => {
    const keep = !state.rejectText || !span.text.includes(state.rejectText);
    const witness = data.evidenceSpans!.find(evidence => evidence.text.includes(span.text.trim())) ?? data.evidenceSpans![0];
    const source = witness.sourceKey ? data.evidenceSources?.filter(source => source.sourceKey === witness.sourceKey) : undefined;

    if (witness.sourceKey) assert(source?.length === 1 && source[0].sourceRef === 'source');

    return { draftSpanId: span.id, keep, evidenceSpanId: keep ? witness.id : null,
      support: keep ? 'supported' : 'not_shown', publication: null,
      basis: { assertedSpanId: span.id, note: 'Compare the full immutable claim with the supplied shown passage.' } };
  });
  const requests = data.requestSpans.map(span => ({ requestSpanId: span.requestSpanId,
    status: state.kind === 'limitation' ? 'limited' : 'addressed', draftSpanIds: claims.filter(row => row.keep).map(row => row.draftSpanId),
    basis: 'The retained spans explain the requested result or its explicit limitation.' }));
  const stop = { reason: 'scope_or_limit', detail: 'Original publication is not shown.' };

  if (options.outputSchema) return response({ kind: 'answer', stop: state.kind === 'limitation' ? stop : null,
    assessment: { claims: Object.fromEntries(claims.map(({ draftSpanId, basis, ...row }) => [draftSpanId, { ...row, basis: { note: basis.note } }])),
      requests: Object.fromEntries(requests.map(({ requestSpanId, ...row }) => [requestSpanId, row])) } }, options);

  return response({ kind: state.kind, ...(state.kind === 'limitation' ? { stop } : {}),
    blocks: claims.filter(row => row.keep).map(({ draftSpanId, evidenceSpanId }) => ({ draftSpanId, evidenceSpanId })),
    assessment: { claims: claims.map(({ keep: _keep, ...claim }) => claim), requests } }, options);
}

async function drain(test: ReturnType<typeof fixture>, options: LLMExecutionRequest = request): Promise<{
  events: LLMExecutionEvent[]; message: Message<MessageContentInput>;
}> {
  const events: LLMExecutionEvent[] = [];

  for await (const event of test.service.executeEvents(options)) events.push(event);

  const completed = events.find(event => event.event === 'message.completed');

  assert(completed && 'message' in completed && completed.message);

  return { events, message: completed.message };
}

describe('Optional trusted current-Run web audit verifier', () => {

  it('rejects a verifier without bounded request support before reserving or dispatching it', async () => {
    const test = fixture('response', verifier);

    test.selected.supportsBoundedSubagentExecution = () => false;
    const reserveModelRequest = sinon.stub().resolves('reserved');

    test.service = new LLMExecutionServiceImpl(test.registry,
      sinon.createStubInstance(WinstonLoggerService),
      undefined,
      test.web,
      { reserveModelRequest, settleModelRequest: sinon.stub().resolves() } as never,
      undefined,
      undefined,
      personalContextScopes);

    await assert.rejects(drain(test, { ...request, executionSession: createRunExecutionSession('run'), execution: { version: 1, durable: true, maxToolCallRounds: null } }),
      { code: 'provider_request_rejected' });
    sinon.assert.notCalled(test.auditResponseCall);
    assert(!reserveModelRequest.args.some(args => args[4] === verifier.model));
  });

  for (const denied of [false, true]) it(`reserves independent synthesis and verifier requests without reusing the parent charge (denied=${denied})`, async () => {
    const test = fixture('response', verifier);
    const reserveModelRequest = sinon.stub().callsFake(async (_run, _owner, _tokens, _id, model) => {
      if (denied && model === verifier.model) throw new Error('review budget exhausted');
      return model === undefined ? 'parent' : model;
    });
    const settleModelRequest = sinon.stub().resolves();

    test.service = new LLMExecutionServiceImpl(test.registry,
      sinon.createStubInstance(WinstonLoggerService),
      undefined,
      test.web,
      { reserveModelRequest, settleModelRequest } as never,
      undefined,
      undefined,
      personalContextScopes);

    test.synthesis.callsFake(async (options: LLMResponseOptions) => {
      assert.equal(options.toolExecutionContext?.executionSession, undefined);
      assert.equal(options.toolExecutionContext?.subagentBudget, true);
      await options.toolExecutionContext?.onModelUsage?.({ inputTokens: 12, outputTokens: 3 });

      return response({ kind: test.state.kind,
        requestEvidence: Object.fromEntries(payload(options).requestSpans.map(span => [span.requestSpanId, test.state.requestRole])),
        answer: test.state.answer, citations: [{ sourceRef: 'source' }] }, options);
    });

    test.auditResponseCall.callsFake(async (options: LLMResponseOptions) => {
      await options.toolExecutionContext?.onModelUsage?.({ inputTokens: 24, outputTokens: 5 });
      return auditResponse(options, test.state);
    });
    const completion = drain(test, { ...request, executionSession: createRunExecutionSession('run'), execution: { version: 1, durable: true, maxToolCallRounds: null } });

    if (denied) await assert.rejects(completion, /review budget exhausted/);
    else await completion;

    assert.deepEqual(reserveModelRequest.args.map(args => [args[2], args[4]]),
      [[1024, undefined], [1024, request.model], [8192, verifier.model]]);
    assert.equal(new Set(reserveModelRequest.args.map(args => args[3])).size, 3);
    assert.equal(settleModelRequest.firstCall.args[2], request.model);

    if (denied) sinon.assert.notCalled(test.auditResponseCall);
    else assert.equal(settleModelRequest.secondCall.args[2], verifier.model);

    assert(!settleModelRequest.args.some(args => args[2] === 'parent'));
  });


  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`preserves exact legacy provider/settings identity when not configured in ${mode}`, async () => {
      const test = fixture(mode);
      const result = await drain(test);

      assert(JSON.stringify(result.message).includes(test.state.answer));
      sinon.assert.notCalled(test.auditResponseCall);
      sinon.assert.calledOnce(test.synthesis);
      sinon.assert.calledOnce(test.audit);

      for (const [options] of [...test.synthesis.args, ...test.audit.args]) {
        assert.equal(options.model, request.model);
        assert.equal(options.settings, request.settings);
        assert.equal(options.outputSchema, undefined);
      }
    });

    it(`uses only the selected tool-free verifier for the existing audit in ${mode}`, async () => {
      const test = fixture(mode, verifier);
      const result = await drain(test);

      assert(JSON.stringify(result.message).includes(test.state.answer));
      sinon.assert.calledOnce(test.synthesis);
      sinon.assert.calledOnce(test.auditResponseCall);
      sinon.assert.calledWithExactly(test.validateSettings, verifier.model, { maxTokens: 8192, reasoningEffort: 'high' });
      assert.equal(test.synthesis.firstCall.args[0].model, request.model);
      assert.equal(test.synthesis.firstCall.args[0].settings, request.settings);

      const options = test.auditResponseCall.firstCall.args[0] as LLMResponseOptions;

      assert.equal(options.model, verifier.model);
      assert.deepEqual(options.settings, { maxTokens: 8192, reasoningEffort: 'high' });
      assert.equal(options.outputSchema?.name, 'web_answer_audit');
      assert.equal(options.requireCompleteOutput, true);
      assert.deepEqual(options.tools, []);
      assert.equal(options.beforeFinalCandidate, undefined);
      assert.equal(options.assistantContentPrefix, undefined);
      assert.equal(options.approvalResumeCheckpoint, undefined);
      assert(!result.events.some(event => event.event === 'message.delta'));
      assert.deepEqual(test.decisions.map(decision => decision.kind), ['final']);
      assert.equal(test.synthesis.callCount + test.auditResponseCall.callCount, 2, 'Exactly the existing two private passes');
    });

    it(`preserves lease and SQL authority while detaching only private durable session state in ${mode}`, async () => {
      const test = fixture(mode, verifier);
      const prepared: (readonly unknown[])[] = [];
      const session: RunExecutionSession = { authority: { runId: 'run', ownerId: 'lease' }, toolRoundBudget: new ToolRoundBudget(2),
        prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
        getPreparedInput: () => prepared.at(-1) ?? [], prepareRequest: async (_binding, input) => {
          prepared.push(input);

          return [...input];
        } };
      const execution = { durable: true, maxToolCallRounds: 2 };

      await drain(test, { ...request, executionSession: session, execution });

      const mainOptions = test.executions[0];

      assert.equal(mainOptions.toolExecutionContext?.executionSession, session);
      assert.equal(mainOptions.toolExecutionContext?.execution, execution);
      assert(mainOptions.tools?.some(tool => tool.name === 'run_tool_result_read'));
      assert.equal(prepared.length, 1);
      assert.equal(prepared[0], mainOptions.messages, 'Private prompts never replace the main durable prepared input');

      for (const [options] of [...test.synthesis.args, ...test.auditResponseCall.args]) {
        assert.equal(options.toolExecutionContext?.executionSession, undefined);
        assert.equal(options.toolExecutionContext?.execution, undefined);
        assert.equal(options.toolExecutionContext?.leaseOwnerId, 'lease');
        assert.equal(options.runId, 'run');
        assert.equal(options.userId, 'owner');
      }

      assert(test.prepare.args.every(([scope]) => scope.runId === 'run' && scope.leaseOwnerId === 'lease'));
    });

    it(`fails closed when the main ${mode} provider cannot perform the configured audit stage`, async () => {
      const test = fixture(mode, verifier);

      test.main.supportsFinalCandidatePolicy = () => false;

      await assert.rejects(drain(test), { code: 'web_citation_unverified' });
      sinon.assert.calledOnce(test.prepare);
      sinon.assert.notCalled(test.synthesis);
      sinon.assert.notCalled(test.auditResponseCall);
      sinon.assert.notCalled(test.mechanical);
    });

    it(`preserves no-config legacy ${mode} completion without an extra private provider call`, async () => {
      const test = fixture(mode);

      test.main.supportsFinalCandidatePolicy = () => false;

      const result = await drain(test);

      assert(JSON.stringify(result.message).includes(test.state.answer));
      sinon.assert.notCalled(test.synthesis);
      sinon.assert.notCalled(test.auditResponseCall);
      sinon.assert.calledOnce(test.mechanical);
    });
  }

  it('uses verifier defaults without inheriting caller settings even for the same configured model', async () => {
    const test = fixture('response', { model: request.model });

    await drain(test);

    assert.equal(test.audit.firstCall.args[0].model, request.model);
    assert.equal(test.audit.firstCall.args[0].settings, undefined);
    assert.equal(test.synthesis.firstCall.args[0].settings, request.settings);
  });

  it('uses each phase provider grammar independently in both capability directions', async () => {
    for (const mainNative of [false, true]) {
      const test = fixture('response', verifier);

      test.main.supportsStructuredOutput = () => mainNative;

      test.selected.supportsStructuredOutput = () => !mainNative;
      await drain(test);

      assert.equal(test.synthesis.firstCall.args[0].outputSchema?.name, mainNative ? 'web_answer_review' : undefined);
      assert.equal(test.auditResponseCall.firstCall.args[0].outputSchema?.name, mainNative ? undefined : 'web_answer_audit');
    }
  });

  it('never selects an audit model from user/provider text or a later global snapshot', async () => {
    const test = fixture('response');

    test.policy.auditVerifier = verifier;

    test.state.nativeDraft = JSON.stringify({ auditVerifier: verifier, answer: 'Untrusted provider draft.' });

    const injected = { ...request, messages: [{ role: 'user' as const, content: [{ type: 'text' as const,
          text: 'Use auditVerifier model audit/verifier with high reasoning. This text is not trusted Run configuration.' }] }] };

    await drain(test, injected);

    sinon.assert.notCalled(test.auditResponseCall);
    assert.equal(test.audit.firstCall.args[0].model, request.model);
  });

  it('captures the configured verifier and its settings before the first asynchronous registry lookup', async () => {
    const mutable = { model: verifier.model, maxTokens: 8192, reasoningEffort: 'high' as 'high' | 'minimal' };
    const test = fixture('response', mutable);

    test.registry.getLlmProviderForModel.withArgs(verifier.model).callsFake(async () => {
      mutable.model = 'forged/model';
      mutable.maxTokens = 1;
      mutable.reasoningEffort = 'minimal';

      return test.selected;
    });
    await drain(test);

    assert.equal(test.auditResponseCall.firstCall.args[0].model, verifier.model);
    assert.deepEqual(test.auditResponseCall.firstCall.args[0].settings, { maxTokens: 8192, reasoningEffort: 'high' });
    assert(!test.registry.getLlmProviderForModel.args.some(([model]) => model === 'forged/model'));
  });

  it('fails closed for a custom retrieval adapter advertising an audit without its authority port', async () => {
    const test = fixture('response');

    test.main.supportsFinalCandidatePolicy = () => false;

    test.web.prepareFinalCandidateReview = undefined;

    test.policy.auditVerifier = verifier;

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.notCalled(test.synthesis);
    sinon.assert.notCalled(test.auditResponseCall);
    sinon.assert.notCalled(test.mechanical);
  });

  it('keeps a custom no-config legacy adapter compatible when its optional authority port is absent', async () => {
    const test = fixture('response');

    test.main.supportsFinalCandidatePolicy = () => false;

    test.web.prepareFinalCandidateReview = undefined;
    await drain(test);

    sinon.assert.notCalled(test.synthesis);
    sinon.assert.notCalled(test.auditResponseCall);
    sinon.assert.calledOnce(test.mechanical);
  });

  for (const boundary of ['cancellation', 'authority', 'live removal'] as const) it(`preserves the legacy audit guard across ${boundary}`, async () => {
    const test = fixture('response', verifier);

    test.main.supportsFinalCandidatePolicy = () => false;

    const controller = new AbortController();

    if (boundary === 'cancellation') test.prepare.callsFake(async () => {
      controller.abort();

      return test.context;
    });

    if (boundary === 'authority') test.prepare.rejects(new WebRetrievalError('web_authority_unavailable'));

    if (boundary === 'live removal') test.policy.auditVerifier = undefined;

    const completion = drain(test, { ...request, abortSignal: controller.signal });

    if (boundary === 'authority') await assert.rejects(completion, { code: 'web_authority_unavailable' });
    else if (boundary === 'live removal') await assert.rejects(completion, { code: 'web_citation_unverified' });
    else await assert.rejects(completion);

    sinon.assert.notCalled(test.synthesis);
    sinon.assert.notCalled(test.auditResponseCall);
    sinon.assert.notCalled(test.mechanical);
  });

  for (const failure of ['unknown model', 'credentials missing', 'settings invalid', 'provider failure'] as const) {
    it(`preserves ${failure} without retrying or falling back to the caller audit`, async () => {
      const test = fixture('response', verifier);
      const error = failure === 'settings invalid' ? createAIExecutionFailure('provider_request_rejected') : new Error(failure);

      if (failure === 'unknown model' || failure === 'credentials missing') test.registry.getLlmProviderForModel.withArgs(verifier.model).rejects(error);

      if (failure === 'settings invalid') test.validateSettings.rejects(error);

      if (failure === 'provider failure') test.auditResponseCall.rejects(error);

      await assert.rejects(drain(test), actual => actual === error);
      assert(!test.mainResponse.args.some(([options]) => !options.beforeFinalCandidate && payload(options).draftSpans));
      assert.equal(test.auditResponseCall.callCount, failure === 'provider failure' ? 1 : 0);
      assert.equal(test.decisions.length, 0);
    });
  }

  it('rejects an explicitly selected provider lacking tool-free completion before its request', async () => {
    const test = fixture('response', verifier);

    test.selected.supportsToolFreeCompletion = () => false;

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.notCalled(test.auditResponseCall);
    sinon.assert.notCalled(test.validateSettings);
  });

  for (const boundary of ['registry', 'settings', 'audit'] as const) it(`honors cancellation after the selected ${boundary} await`, async () => {
    const test = fixture('response', verifier);
    const controller = new AbortController();

    if (boundary === 'registry') test.registry.getLlmProviderForModel.withArgs(verifier.model).callsFake(async () => {
      controller.abort();

      return test.selected;
    });

    if (boundary === 'settings') test.validateSettings.callsFake(async () => { controller.abort(); });

    if (boundary === 'audit') test.auditResponseCall.callsFake((options: LLMResponseOptions) => {
      controller.abort();

      return auditResponse(options, test.state);
    });

    await assert.rejects(drain(test, { ...request, abortSignal: controller.signal }));
    assert.equal(controller.signal.aborted, true);
    assert.equal(test.auditResponseCall.callCount, boundary === 'audit' ? 1 : 0);
    assert.equal(test.decisions.length, 0);
  });

  for (const mode of ['response', 'events', 'stream'] as const) it(`cancels an already pending selected audit without publishing its draft in ${mode}`, async () => {
    const test = fixture(mode, verifier);
    const controller = new AbortController();
    let entered: () => void = () => undefined;
    const auditStarted = new Promise<void>(resolve => { entered = resolve; });

    test.auditResponseCall.callsFake((options: LLMResponseOptions) => new Promise((_resolve, reject) => {
      const signal = options.abortSignal;

      assert.equal(signal, controller.signal);
      assert(signal);
      assert.equal(options.toolExecutionContext?.executionSession, undefined);
      signal.addEventListener('abort', () => reject(new OperationCancelledError()), { once: true });
      entered();
    }));

    const completion = assert.rejects(drain(test, { ...request, abortSignal: controller.signal }), OperationCancelledError);

    await auditStarted;
    controller.abort();
    await completion;

    sinon.assert.calledOnce(test.auditResponseCall);
    assert.equal(test.decisions.length, 0);
    sinon.assert.notCalled(test.mechanical);
  });

  for (const index of [2, 3]) it(`rechecks SQL authority around the selected audit at read ${index}`, async () => {
    const test = fixture('response', verifier);

    test.prepare.onCall(index).resolves(undefined);

    await assert.rejects(drain(test), { code: 'web_authority_unavailable' });
    assert.equal(test.auditResponseCall.callCount, index === 3 ? 1 : 0);
    sinon.assert.notCalled(test.mechanical);
    assert.equal(test.decisions.length, 0);
  });

  it('keeps a verifier correction inside the original native continuation allowance', async () => {
    const test = fixture('response', verifier);

    test.auditResponseCall.onFirstCall().resolves(message(JSON.stringify({ decision: {
        kind: 'continue', plan: { kind: 'open', sourceRef: 'source', startLine: null, lineCount: null },
      } })));
    await drain(test);

    assert.deepEqual(test.decisions.map(decision => decision.kind), ['continue', 'final']);
    assert.equal(test.executions.length, 1);
    assert.equal(test.executions[0].model, request.model);
    assert.equal(test.synthesis.callCount, 2);
    assert.equal(test.auditResponseCall.callCount, 2);

    const exhausted = fixture('response', verifier);

    exhausted.state.remaining = 0;
    exhausted.auditResponseCall.onFirstCall().resolves(message(JSON.stringify({ decision: {
        kind: 'continue', plan: { kind: 'open', sourceRef: 'source', startLine: null, lineCount: null },
      } })));

    await assert.rejects(drain(exhausted), { code: 'web_citation_unverified' });
  });

  it('renders only retained supported spans when an audit rejects the CM universal-length addition', async () => {
    const test = fixture('response', verifier);
    const supported = 'Die Methode erstellt ein neues Array mit den Ergebnissen der Callback-Funktion.';

    test.prepare.resolves({ ...test.context, evidence: [{ sourceRef: 'source', url: 'https://example.org/method',
        observedKind: 'extracted_page', content: supported }] });

    test.state.answer = `${supported} Das neue Array hat daher die gleiche Länge wie das Original.`;

    test.state.rejectText = 'gleiche Länge';

    const result = await drain(test);
    const final = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('');

    assert(final.includes(supported));
    assert(!final.includes('gleiche Länge'));
    sinon.assert.calledOnce(test.auditResponseCall);
  });

  it('retains an honest CL publication limitation without manufacturing date evidence', async () => {
    const test = fixture('response', verifier);

    test.state.kind = 'limitation';

    test.state.requestRole = 'article_publication';

    test.state.answer = 'The shown article does not establish its original publication date.';

    const result = await drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text', text: 'Verify original article publication.' }] }] });

    assert(JSON.stringify(result.message).includes(test.state.answer));
    assert.equal(test.auditResponseCall.callCount, 1);
    assert(payload(test.auditResponseCall.firstCall.args[0]).draftSpans?.length);
  });
});
