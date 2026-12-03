import { personalContextScopes } from '../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { LLMExecutionServiceImpl } from './LLMExecutionServiceImpl.js';
import { LLMProviderRegistryImpl } from '../../../infrastructure/ai/llm/LLMProviderRegistryImpl.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import type { LLMProvider, LLMResponseOptions } from '../../ports/ai/llm/LLMProvider.js';
import type { Message, MessageContentInput } from '../../models/messages/Message.js';
import type { LLMExecutionEvent } from '../../models/messages/MessageEvent.js';
import type { WebFinalCandidateReview, WebRetrievalService } from '../../ports/services/WebRetrievalService.js';
import type { LLMExecutionRequest } from '../../params/chat/LLMExecutionRequest.js';
import { ToolRoundBudget } from '../runs/ToolRoundBudget.js';
import type { RunExecutionSession } from '../runs/RunExecutionSession.js';
import { WebRetrievalError } from '../../errors/WebRetrievalError.js';
import { withFixtureRequestEvidence } from './WebReviewFixtures.test.js';
import type { WebAuditRevisionContext } from '../web/review/audit/WebAuditRevisionContextPolicy.js';
import type { WebRequestEvidenceRole } from '../web/evidence/WebRequestEvidencePolicy.js';

const message = (text: string): Message<MessageContentInput> => ({ id: 'answer', conversationId: 'conversation', role: 'assistant',
  content: [{ type: 'reasoning_text', text: 'Original reasoning' }, { type: 'image', mediaId: 'image' }, { type: 'text', text }] });
const context: WebFinalCandidateReview = { unobservedUrls: [], evidence: [], searches: [
  { invocationId: 'search', arguments: { query: 'technical identifier', language: 'de', includeDomains: ['example.org'], maxResults: 3 }, resultCount: 0 },
], sources: [] };
const request = { messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Bitte suche auf Deutsch, nur example.org.' }] }],
  instructions: 'GAIA persona and tool instructions', userId: 'owner', runId: 'run', conversationId: 'conversation',
  leaseOwnerId: 'lease', model: 'fixture/model', tools: [{ name: 'web' }], settings: { maxTokens: 1024 } };

interface AuditPayload {
  continuationAllowed: boolean;
  draftSpans: { id: string; text: string }[];
  evidenceSpans: { id: string; sourceKey?: string; sourceRef?: string; url?: string; observedKind?: 'search_result' | 'extracted_page'; contextIndex?: number; text: string }[];
  evidenceSources?: { sourceKey: string; sourceRef: string; url: string; observedKind: 'search_result' | 'extracted_page' }[];
  requestSpans: { requestSpanId: string; text: string; active: boolean }[];
  latestUserRequest: string;
  revisionGuidance?: 'quotation_integrity' | 'strict_json';
  revisionReason?: 'missing_objective' | 'unsupported_claim' | 'missing_limitation' | 'publication_unverified';
  requestEvidenceRequirements?: { id: string; text: string; active: boolean; role: WebRequestEvidenceRole }[];
  priorAuditFeedback?: WebAuditRevisionContext;
}
const auditPayload = (options: LLMResponseOptions): AuditPayload => resolveAuditSources(JSON.parse(options.messages[0].content
  .flatMap(item => item.type === 'text' ? [item.text] : []).join('')) as AuditPayload);

function resolveAuditSources(payload: AuditPayload): AuditPayload {
  if (!Array.isArray(payload.evidenceSpans)) return payload;

  return { ...payload, evidenceSpans: payload.evidenceSpans.map(span => {
      if (!Object.hasOwn(span, 'sourceKey')) return span;

      const matches = payload.evidenceSources?.filter(source => source.sourceKey === span.sourceKey) ?? [];

      assert.equal(matches.length, 1, 'Unknown or duplicate audit source key');

      const source = matches[0];

      assert(source.sourceRef && source.url && ['search_result', 'extracted_page'].includes(source.observedKind));

      const { sourceKey: _sourceKey, ...body } = span;

      return { ...body, sourceRef: source.sourceRef, url: source.url, observedKind: source.observedKind };
    }) };
}
const publicationSynthesis = (options: LLMResponseOptions, text: string, role: 'article_publication' | 'other',
  kind: 'final' | 'limitation' = 'final') => message(JSON.stringify({ kind, answer: text, citations: [{ sourceRef: 'source' }],
  requestEvidence: Object.fromEntries(auditPayload(options).requestSpans.map(span => [span.requestSpanId, role])) }));
const auditSelection = (options: LLMResponseOptions, text: string, sourceRef: string, quote: string) => {
  const payload = auditPayload(options);
  const draft = payload.draftSpans.find(span => span.text.trim() === text.trim());
  const evidence = payload.evidenceSpans.find(span => span.sourceRef === sourceRef && span.text.includes(quote));

  assert(draft, `Missing actual draft span: ${text}`);
  assert(evidence, `Missing actual evidence span: ${quote}`);

  return { draftSpanId: draft.id, evidenceSpanId: evidence.id };
};
const audited = (text: string, sourceRef: string, quote: string, kind: 'final' | 'limitation' = 'final') =>
  (options: LLMResponseOptions) => message(JSON.stringify(auditedEnvelope(options, [auditSelection(options, text, sourceRef, quote)], kind, {
    ...(kind === 'limitation' ? { stop: { reason: 'no_useful_path', detail: 'The requested publication date is absent from the shown evidence.' } } : {}),
  })));

function auditedEnvelope(options: LLMResponseOptions, blocks: { draftSpanId: string; evidenceSpanId: string }[],
  kind: 'final' | 'limitation' = 'final', extra: object = {}) {
  const payload = auditPayload(options);

  return { kind, blocks, assessment: {
      claims: payload.draftSpans.map(span => {
        const block = blocks.find(item => item.draftSpanId === span.id);

        return { draftSpanId: span.id, evidenceSpanId: block?.evidenceSpanId ?? null,
          publication: null, support: block ? 'supported' : 'not_shown', basis: { asserted: 'Fixture proposition.', shown: 'Fixture passage comparison.' } };
      }),
      requests: payload.requestSpans.map(span => ({ requestSpanId: span.requestSpanId, status: kind === 'limitation' ? 'limited' : 'addressed',
        draftSpanIds: blocks.map(block => block.draftSpanId), basis: 'Fixture requested outcome.' })),
    }, ...extra };
}

function nativeAuditEnvelope(options: LLMResponseOptions, blocks: { draftSpanId: string; evidenceSpanId: string }[]) {
  const value = auditedEnvelope(options, blocks);

  return { kind: 'answer', stop: null, assessment: {
      claims: Object.fromEntries(value.assessment.claims.map(claim => [claim.draftSpanId, {
        keep: blocks.some(block => block.draftSpanId === claim.draftSpanId),
        evidenceSpanId: claim.evidenceSpanId, publication: null, support: claim.support,
        basis: { note: 'The original full assertion is compared with this exact passage.' },
      }])),
      requests: Object.fromEntries(value.assessment.requests.map(({ requestSpanId, ...row }) => [requestSpanId, row])),
    } };
}

function assertOriginalEvidenceProjection(audit: AuditPayload, original: { evidence: { sourceRef?: string; url: string; content: string }[] }) {
  const resolved = resolveAuditSources(audit);

  assert(resolved.evidenceSpans.length > 0);

  for (const span of resolved.evidenceSpans) assert(original.evidence.some(passage => passage.sourceRef === span.sourceRef
    && passage.url === span.url && passage.content.includes(span.text)));
}

function fixture(mode: 'response' | 'events' | 'stream') {
  const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
  const logger = sinon.createStubInstance(WinstonLoggerService);
  const review = sinon.stub().resolves(message(JSON.stringify({ kind: 'limitation', answer: 'Keine passenden Belege gefunden.', citations: [] })));
  const decisions: unknown[] = [];
  const privateReviewSource = { value: '' };
  const executionOptions: LLMResponseOptions[] = [];
  const remainingTurns = { value: 8 };
  const draft = { text: 'Unsupported answer from memory.' };
  const run = async (options: LLMResponseOptions) => {
    executionOptions.push(options);
    if (options.toolExecutionContext && privateReviewSource.value) {
      options.toolExecutionContext = { ...options.toolExecutionContext,
        beforeFirstModelRequest: async () => { throw new Error('Private review repeated the Run reservation'); },
        ...(privateReviewSource.value === 'proposal' ? { firstToolProposal: {
          runId: 'run', messageId: 'message', contextRevision: 1, sourceHash: 'source', schemaHash: 'schema',
          contextHash: 'context', name: 'lookup', arguments: '{}'
        } } : {})
      };
    }

    if (!options.beforeFinalCandidate) throw new Error('Missing terminal policy');

    let remaining = remainingTurns.value;

    while (remaining >= 0) {
      const decision = await options.beforeFinalCandidate(message(draft.text), remaining);

      decisions.push(decision);

      if (decision.kind === 'final') return decision.message;

      remaining -= 1;
    }

    throw new Error('Native turn allowance exhausted');
  };
  const synthesisRequirements = { enabled: true };
  const getResponse = sinon.stub().callsFake(async (options: LLMResponseOptions) => {
    if (options.tools?.length !== 0) return run(options);

    const response = await review(options);

    return synthesisRequirements.enabled ? withFixtureRequestEvidence(response, options) : response;
  });
  const provider: LLMProvider = { id: 'test', getResponse, getModels: async () => [], isValidModel: async () => true,
    supportsToolFreeCompletion: () => true, supportsFinalCandidatePolicy: () => true };
  const events = async function* (options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    yield { event: 'message.delta', delta: 'Unsupported draft' };
    yield { event: 'message.completed', message: await run(options) };
  };

  if (mode === 'events') provider.getResponseEvents = events;

  if (mode === 'stream') provider.getResponseStream = events;

  registry.getLlmProviderForModel.resolves(provider);

  const prepareFinalCandidateReview = sinon.stub().resolves(context);
  const prepareCitationCorrection = sinon.stub().resolves(undefined);
  const policy = { enabled: true };
  const web = { prepareFinalCandidateReview, prepareCitationCorrection, snapshotPolicy: () => policy } as unknown as WebRetrievalService;
  const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      web,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

  return { service, review, provider, privateReviewSource, executionOptions, prepareFinalCandidateReview, prepareCitationCorrection, decisions, remainingTurns, draft, policy, synthesisRequirements };
}

async function drain(test: ReturnType<typeof fixture>, options: LLMExecutionRequest = request) {
  const events: LLMExecutionEvent[] = [];

  for await (const event of test.service.executeEvents(options)) events.push(event);

  const completed = events.find(event => event.event === 'message.completed');

  assert(completed && 'message' in completed && completed.message);

  return { events, message: completed.message };
}

describe('Managed web provider-native terminal policy', () => {
  it('resolves compact fixture rows through their exact source table without inventing partial legacy metadata', () => {
    const legacy = { id: 'e2', text: 'Legacy passage.', sourceRef: 'partial' };
    const payload: AuditPayload = { continuationAllowed: false, latestUserRequest: 'Explain.', draftSpans: [], requestSpans: [],
      evidenceSpans: [{ id: 'e1', text: 'Actual passage.', sourceKey: 'source_1' }, legacy],
      evidenceSources: [{ sourceKey: 'source_1', sourceRef: 'capture', url: 'https://example.org/page', observedKind: 'extracted_page' }] };
    const snapshot = structuredClone(payload);
    const resolved = resolveAuditSources(payload);

    assert.deepEqual(resolved.evidenceSpans[0], { id: 'e1', text: 'Actual passage.', sourceRef: 'capture',
      url: 'https://example.org/page', observedKind: 'extracted_page' });
    assert.equal(resolved.evidenceSpans[1], legacy);
    assert.deepEqual(payload, snapshot);
    assert.throws(() => resolveAuditSources({ ...payload, evidenceSpans: [{ ...payload.evidenceSpans[0], sourceKey: 'unknown' }] }),
      /Unknown or duplicate audit source key/u);
    assert.throws(() => resolveAuditSources({ ...payload, evidenceSources: [...payload.evidenceSources!, payload.evidenceSources![0]] }),
      /Unknown or duplicate audit source key/u);
  });

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`retains exact negative feedback through an unrelated quotation repair in the existing ${mode} allowance`, async () => {
      const test = fixture(mode);

      test.provider.supportsStructuredOutput = () => true;

      test.remainingTurns.value = 2;

      const rejected = 'The output always preserves length and position.';
      const quoted = 'The method says “this invented quotation is absent from the actual shown source”.';
      const supported = 'Each new array element is a callback result.';
      const url = 'https://example.org/method';

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'source', url, observedKind: 'extracted_page', content: supported },
        ] });

      const synthesis = (answer: string) => message(JSON.stringify({ decision: { kind: 'final', answer, citations: [{ sourceRef: 'source' }] } }));

      test.review.onCall(0).resolves(synthesis(rejected));

      test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
        const value = nativeAuditEnvelope(options, []);
        const payload = auditPayload(options);

        for (const row of Object.values(value.assessment.claims)) {
          row.support = 'broader_than_evidence';
          row.evidenceSpanId = payload.evidenceSpans[0].id;
        }

        for (const row of Object.values(value.assessment.requests)) {
          row.status = 'unresolved';
          row.draftSpanIds = [];
        }

        return message(JSON.stringify({ decision: value }));
      });

      test.review.onCall(2).resolves(synthesis(quoted));

      test.review.onCall(3).callsFake((options: LLMResponseOptions) => message(JSON.stringify({ decision:
          nativeAuditEnvelope(options, [auditSelection(options, quoted, 'source', supported)]),
      })));

      test.review.onCall(4).resolves(synthesis(supported));

      test.review.onCall(5).callsFake((options: LLMResponseOptions) => message(JSON.stringify({ decision:
          nativeAuditEnvelope(options, [auditSelection(options, supported, 'source', supported)]),
      })));

      const result = await drain(test);
      const payloads = test.review.args.map(([options]) => auditPayload(options));

      assert.equal(payloads.length, 6);
      assert(!payloads[0].priorAuditFeedback && !payloads[1].priorAuditFeedback);
      assert(payloads.slice(2).every(payload => payload.priorAuditFeedback?.items.some(item => item.text === rejected)));
      assert.equal(payloads[4].revisionGuidance, 'quotation_integrity');
      assert(payloads.filter(payload => payload.draftSpans).every(payload => !payload.draftSpans.some(span => span.text.includes('[example.org]'))));
      assert(JSON.stringify(result.message).includes(supported) && JSON.stringify(result.message).includes(url));
      assert(!JSON.stringify(result.events).includes(rejected));
      assert(!JSON.stringify(result.events).includes('priorAuditFeedback'));
      assert.deepEqual(test.decisions.map(decision => (decision as { kind: string }).kind), ['continue', 'continue', 'final']);

      test.review.resetBehavior();

      test.review.callsFake((options: LLMResponseOptions) => Object.hasOwn(auditPayload(options), 'draftSpans')
        ? message(JSON.stringify({ decision: nativeAuditEnvelope(options, [auditSelection(options, supported, 'source', supported)]) }))
        : synthesis(supported));
      await drain(test);

      assert(test.review.args.slice(6).every(([options]) => !auditPayload(options).priorAuditFeedback));
    });
  }

  const publicationRequest = { ...request, messages: [{ role: 'user' as const,
    content: [{ type: 'text' as const, text: 'Verify the original article publication date from the opened article.' }] }] };
  const publicationClaim = 'The article was originally published October 23, 2026.';
  const publicationGap = 'The shown article does not establish its original publication date.';
  const articleBody = 'The article explains a newly reported experiment.';

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`retains durable execution authority while withholding unverified ${mode} web text`, async () => {
      const test = fixture(mode);


      const session: RunExecutionSession = {
        authority: { runId: 'run', ownerId: 'lease' },
        toolRoundBudget: new ToolRoundBudget(8),
        prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
        getPreparedInput: () => [],
        prepareRequest: async (_binding, input) => [...input],
      };
      test.privateReviewSource.value = mode === 'stream' ? 'resume' : 'proposal';
      const execution = { durable: true, maxToolCallRounds: 8 };
      const result = await drain(test, { ...request, execution, executionSession: session });
      const options = test.executionOptions[0];

      assert(!result.events.some(event => event.event === 'message.delta'));
      assert.equal(result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''), 'Keine passenden Belege gefunden.');
      assert.equal(options.toolExecutionContext?.executionSession, session);
      assert.equal(options.toolExecutionContext?.execution, execution);
      assert.equal(options.toolExecutionContext?.leaseOwnerId, 'lease');
      assert(options.tools?.some(tool => tool.name === 'run_tool_result_read'));

      const privateOptions = test.review.firstCall.args[0] as LLMResponseOptions;

      assert.equal(typeof options.toolExecutionContext?.beforeFirstModelRequest, 'function');
      assert.equal(!!options.toolExecutionContext?.firstToolProposal, test.privateReviewSource.value === 'proposal');
      assert.equal(privateOptions.toolExecutionContext?.firstToolProposal, undefined);
      assert.equal(privateOptions.toolExecutionContext?.beforeFirstModelRequest, undefined);
      assert.deepEqual(privateOptions.toolExecutionContext?.selectedFunctionNames, []);
      assert.equal(privateOptions.toolExecutionContext?.executionSession, undefined);
      assert.equal(privateOptions.toolExecutionContext?.execution, undefined);
      assert.equal(privateOptions.toolExecutionContext?.leaseOwnerId, 'lease');
      assert.equal(options.toolExecutionContext?.executionSession, session);
    });

    it(`repairs an unwitnessed ${mode} limitation without publishing its private prose`, async () => {
      const test = fixture(mode);

      test.remainingTurns.value = 1;

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'source', url: 'https://example.org/article', observedKind: 'extracted_page', content: articleBody },
        ] });

      test.review.onCall(0).callsFake(options => message(JSON.stringify({ kind: 'limitation',
        answer: publicationGap, citations: [],
        requestEvidence: Object.fromEntries(auditPayload(options).requestSpans.map(span => [span.requestSpanId, 'article_publication'])),
      })));

      test.review.onCall(1).callsFake(options => publicationSynthesis(options, publicationGap, 'article_publication', 'limitation'));

      test.review.onCall(2).callsFake(audited(publicationGap, 'source', articleBody, 'limitation'));

      const result = await drain(test, publicationRequest);

      assert.equal(test.decisions.length, 2);
      assert.equal((test.decisions[0] as { kind: string }).kind, 'continue');
      assert(!result.events.some(event => event.event === 'message.delta'));
      assert(result.message.content.some(item => item.type === 'text' && item.text.includes(publicationGap)));
      assert(result.message.content.some(item => item.type === 'text' && item.text.includes('https://example.org/article')));
      assert.equal(test.review.callCount, 3);
    });

    it(`requires public limitation synthesis before an audit can downgrade a confident ${mode} publication answer`, async () => {
      const test = fixture(mode);

      test.remainingTurns.value = 1;

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'source', url: 'https://example.org/article', observedKind: 'extracted_page', content: articleBody },
        ] });

      test.review.onCall(0).callsFake(options => publicationSynthesis(options, publicationClaim, 'article_publication'));
      // The failed live audit privately admitted the missing date, while retaining its positive assertion.
      test.review.onCall(1).callsFake(audited(publicationClaim, 'source', articleBody, 'limitation'));

      test.review.onCall(2).callsFake(options => publicationSynthesis(options, publicationGap, 'other', 'limitation'));

      test.review.onCall(3).callsFake(audited(publicationGap, 'source', articleBody, 'limitation'));

      const result = await drain(test, publicationRequest);
      const payloads = test.review.args.map(([options]) => auditPayload(options));

      assert.equal(test.review.callCount, 4);
      assert.deepEqual(payloads.map(payload => payload.revisionReason), [undefined, undefined, 'missing_limitation', 'missing_limitation']);
      assert(result.message.content.some(item => item.type === 'text' && item.text.includes(publicationGap)));
      assert(!JSON.stringify(result.events).includes(publicationClaim));
      assert(!JSON.stringify(result.events).includes('missing_limitation'));
      assert.deepEqual(test.decisions.map(decision => (decision as { kind: string }).kind), ['continue', 'final']);
    });

    it(`pins publication verification across a null-claim ${mode} retry and resets for a separate task`, async () => {
      const test = fixture(mode);

      test.remainingTurns.value = 1;

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'source', url: 'https://example.org/article', observedKind: 'extracted_page', content: articleBody },
        ] });

      test.review.onCall(0).callsFake(options => publicationSynthesis(options, publicationClaim, 'article_publication'));

      test.review.onCall(1).callsFake(audited(publicationClaim, 'source', articleBody));

      test.review.onCall(2).callsFake(options => publicationSynthesis(options, publicationGap, 'other', 'limitation'));

      test.review.onCall(3).callsFake(audited(publicationGap, 'source', articleBody, 'limitation'));

      const result = await drain(test, publicationRequest);
      const payloads = test.review.args.map(([options]) => auditPayload(options));

      assert.equal(payloads.length, 4);
      assert.deepEqual(payloads.map(payload => payload.revisionReason), [undefined, undefined, 'publication_unverified', 'publication_unverified']);
      assert(!payloads[0].requestEvidenceRequirements);
      assert(payloads.slice(1).every(payload => payload.requestEvidenceRequirements?.every(item => item.role === 'article_publication')));
      assert(result.message.content.some(item => item.type === 'text' && item.text.includes(publicationGap)));
      assert(!JSON.stringify(result.events).includes(publicationClaim));
      assert(!JSON.stringify(result.events).includes('requestEvidence'));

      test.review.resetBehavior();

      test.review.callsFake(options => Object.hasOwn(auditPayload(options), 'draftSpans')
        ? audited(articleBody, 'source', articleBody)(options) : publicationSynthesis(options, articleBody, 'other'));
      await drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text', text: 'Summarize the opened article.' }] }] });

      const next = test.review.args.slice(4).map(([options]) => auditPayload(options));

      assert.equal(next.length, 2);
      assert(!next[0].requestEvidenceRequirements);
      assert(next[1].requestEvidenceRequirements?.every(item => item.role === 'other'));
    });

    it(`rejects a repeated ${mode} publication claim even when its synthesis tries to downgrade the obligation`, async () => {
      const test = fixture(mode);

      test.remainingTurns.value = 1;

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'source', url: 'https://example.org/article', observedKind: 'extracted_page', content: articleBody },
        ] });

      test.review.onCall(0).callsFake(options => publicationSynthesis(options, publicationClaim, 'article_publication'));

      test.review.onCall(1).callsFake(audited(publicationClaim, 'source', articleBody));

      test.review.onCall(2).callsFake(options => publicationSynthesis(options, publicationClaim, 'other'));

      test.review.onCall(3).callsFake(audited(publicationClaim, 'source', articleBody));

      await assert.rejects(drain(test, publicationRequest), { code: 'web_citation_unverified' });
      assert.equal(test.review.callCount, 4);
      assert.deepEqual(test.decisions.map(decision => (decision as { kind: string }).kind), ['continue']);
      assert(auditPayload(test.review.lastCall.args[0]).requestEvidenceRequirements?.every(item => item.role === 'article_publication'));
    });
  }

  it('accepts a retained publication witness for the exact pinned objective', async () => {
    const test = fixture('response');
    const date = 'October 23, 2026';

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'source', url: 'https://example.org/article', observedKind: 'extracted_page', content: `Published: ${date}` },
      ] });

    test.review.onCall(0).callsFake(options => publicationSynthesis(options, publicationClaim, 'article_publication'));

    test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
      const selection = auditSelection(options, publicationClaim, 'source', date);
      const value = auditedEnvelope(options, [selection]);
      const claims = value.assessment.claims.map(claim => ({ ...claim, publication: claim.draftSpanId === selection.draftSpanId
          ? { role: 'original_publication', evidenceSpanId: selection.evidenceSpanId, value: date } : null }));

      return message(JSON.stringify({ ...value, assessment: { ...value.assessment, claims } }));
    });

    const result = await drain(test, publicationRequest);

    assert(result.message.content.some(item => item.type === 'text' && item.text.includes(publicationClaim)));
    assert.equal(test.review.callCount, 2);
    assert(!JSON.stringify(result.events).includes('requestEvidence'));
  });

  it('requires a complete synthesis obligation map without inferring missing classifications', async () => {
    const test = fixture('response');

    test.synthesisRequirements.enabled = false;

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    assert.equal(test.review.callCount, 1);
    assert.equal(test.decisions.length, 0);
  });

  it('pins a publication obligation from a valid continuation before any answer audit', async () => {
    const test = fixture('response');

    test.remainingTurns.value = 1;

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'source', url: 'https://example.org/article', observedKind: 'extracted_page', content: articleBody },
      ] });

    test.review.onCall(0).callsFake((options: LLMResponseOptions) => message(JSON.stringify({ kind: 'continue',
      plan: { kind: 'search', basedOnInvocationId: 'search', query: 'article original publication' },
      requestEvidence: Object.fromEntries(auditPayload(options).requestSpans.map(span => [span.requestSpanId, 'article_publication'])) })));

    test.review.onCall(1).callsFake(options => publicationSynthesis(options, publicationClaim, 'other'));

    test.review.onCall(2).callsFake(audited(publicationClaim, 'source', articleBody));

    await assert.rejects(drain(test, publicationRequest), { code: 'web_citation_unverified' });
    assert.equal(test.review.callCount, 3);
    assert(auditPayload(test.review.lastCall.args[0]).requestEvidenceRequirements?.every(item => item.role === 'article_publication'));
    assert.deepEqual(test.decisions.map(decision => (decision as { kind: string }).kind), ['continue']);
  });

  it('isolates publication obligations between concurrent executions', async () => {
    const test = fixture('response');

    test.remainingTurns.value = 1;

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'source', url: 'https://example.org/article', observedKind: 'extracted_page', content: articleBody },
      ] });

    let releaseFirst!: () => void;
    let pauseFirst!: () => void;
    const released = new Promise<void>(resolve => { releaseFirst = resolve; });
    const paused = new Promise<void>(resolve => { pauseFirst = resolve; });
    let firstSynthesis = true;

    test.review.callsFake(async (options: LLMResponseOptions) => {
      const payload = auditPayload(options);
      const first = payload.latestUserRequest.startsWith('First execution');

      if (Object.hasOwn(payload, 'draftSpans')) {
        const text = payload.draftSpans.some(span => span.text.trim() === publicationClaim) ? publicationClaim : first ? publicationGap : articleBody;

        return audited(text, 'source', articleBody, text === publicationGap ? 'limitation' : 'final')(options);
      }

      if (first && firstSynthesis) {
        firstSynthesis = false;

        return publicationSynthesis(options, publicationClaim, 'article_publication');
      }

      if (first) {
        pauseFirst();
        await released;
      }

      return publicationSynthesis(options, first ? publicationGap : articleBody, 'other', first ? 'limitation' : 'final');
    });

    const execute = (text: string) => drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text', text }] }] });
    const first = execute('First execution: verify original article publication.');

    try {
      await paused;
      await execute('Second execution: summarize the opened article.');

      const second = test.review.args.map(([options]) => auditPayload(options)).filter(payload => payload.latestUserRequest.startsWith('Second execution'));

      assert.equal(second.length, 2);
      assert(!second[0].requestEvidenceRequirements);
      assert(second[1].requestEvidenceRequirements?.every(item => item.role === 'other'));
    } finally { releaseFirst(); }

    await first;

    const firstPayloads = test.review.args.map(([options]) => auditPayload(options)).filter(payload => payload.latestUserRequest.startsWith('First execution'));

    assert(firstPayloads.slice(1).every(payload => payload.requestEvidenceRequirements?.every(item => item.role === 'article_publication')));
  });

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`drops an unsupported input guarantee while preserving the requested source-bound ${mode} explanation`, async () => {
      const test = fixture(mode);
      const supported = 'Die Methode erstellt ein neues Array mit den Ergebnissen der Funktion.';
      const unsupported = 'Das ursprüngliche Array kann bei der Ausführung nicht verändert werden.';
      const sourceRef = 'source';
      const url = 'https://example.org/method';

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef, url, observedKind: 'extracted_page', content: supported },
        ] });

      test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer: `${supported} ${unsupported}`,
        citations: [{ sourceRef }] })));

      test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
        const value = auditedEnvelope(options, [auditSelection(options, supported, sourceRef, supported)]);
        const payload = auditPayload(options);
        const rejected = payload.draftSpans.find(span => span.text.trim() === unsupported);
        const witness = payload.evidenceSpans.find(span => span.sourceRef === sourceRef && span.text.includes(supported));

        assert(rejected && witness);
        value.assessment.claims = value.assessment.claims.map(claim => claim.draftSpanId === rejected.id
          ? { ...claim, evidenceSpanId: witness.id, support: 'broader_than_evidence',
            basis: { asserted: unsupported, shown: supported } } : claim);

        return message(JSON.stringify(value));
      });

      const result = await drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text',
            text: 'Erkläre anhand der gelesenen Seite, wie die Methode ihr neues Array bildet.' }] }] });
      const rendered = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');

      assert(rendered.includes(supported));
      assert(rendered.includes(url));
      assert(!JSON.stringify(result.events).includes(unsupported));
      assert.equal(test.review.callCount, 2);
    });

    it(`accepts recorded research navigation without demanding a starting-page mention or verbatim quote in ${mode}`, async () => {
      const test = fixture(mode);
      const startUrl = 'https://example.org/methods';
      const targetUrl = 'https://example.org/method';
      const shown = 'Die Methode erstellt ein neues Array mit dem Ergebnis der Funktion für jedes Element.';
      const answer = 'Jedes Element des neuen Arrays enthält das zugehörige Ergebnis der Funktion.';
      const readHistory: NonNullable<WebFinalCandidateReview['readHistory']> = { omittedCount: 0, reads: [
          { invocationId: 'first-open', tool: 'web_open', sourceRef: 'start', url: startUrl, startLine: 1, endLine: 80,
            origin: { kind: 'url', url: startUrl } },
          { invocationId: 'follow', tool: 'web_follow_link', sourceRef: 'target', url: targetUrl, startLine: 1, endLine: 80,
            origin: { kind: 'link', sourceRef: 'start', linkId: 'link_17' } },
        ] };

      test.prepareFinalCandidateReview.resolves({ ...context, searches: [], readHistory, evidence: [
          { sourceRef: 'start', url: startUrl, observedKind: 'extracted_page', content: 'Diese Seite verlinkt die Methodendokumentation.' },
          { sourceRef: 'target', url: targetUrl, observedKind: 'extracted_page', content: shown },
        ], sources: [
          { sourceRef: 'start', observedKind: 'extracted_page', links: [{ id: 'link_17', url: targetUrl, text: 'Methode' }] },
          { sourceRef: 'target', observedKind: 'extracted_page', links: [] },
        ] });

      test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer, citations: [{ sourceRef: 'target' }] })));

      test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
        const value = auditedEnvelope(options, [auditSelection(options, answer, 'target', shown)]);

        assert.equal(value.assessment.requests.length, 2);
        value.assessment.requests[0] = { ...value.assessment.requests[0], status: 'constraint_satisfied', draftSpanIds: [],
          basis: 'Recorded first-open and follow establish the requested research sequence, not an answer-opening requirement.' };

        return message(JSON.stringify(value));
      });

      const result = await drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text',
            text: `Beginne mit ${startUrl} und folge einem aufgezeichneten Link. Erkläre die Beziehung zwischen neuem Array und Funktionsergebnissen und zitiere die genaue Methodenseite.` }] }] });
      const rendered = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');

      assert(rendered.includes(answer));
      assert(rendered.includes(targetUrl));
      assert(!rendered.includes(startUrl));
      assert.equal(test.review.callCount, 2);

      for (const [options] of test.review.args) {
        const payload = JSON.parse((options as LLMResponseOptions).messages[0].content
          .flatMap(item => item.type === 'text' ? [item.text] : []).join(''));

        assert.deepEqual(payload.readHistory, { planningOnly: true, ...readHistory });
      }

      assert.deepEqual(test.decisions.map(decision => (decision as { kind: string }).kind), ['final']);
    });

    for (const reason of ['missing_objective', 'unsupported_claim', 'missing_limitation', 'publication_unverified'] as const) {
      it(`keeps the validated ${reason} private across ${mode} revisions and resets it on a new execution`, async () => {
        const test = fixture(mode);

        test.remainingTurns.value = 1;

        const text = 'Actual shown text.';

        test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
            { sourceRef: 'source', url: 'https://example.org/source', content: text, observedKind: 'extracted_page' },
          ] });

        let revise = true;

        test.review.callsFake((options: LLMResponseOptions) => {
          if (!Object.hasOwn(auditPayload(options), 'draftSpans')) {
            return message(JSON.stringify({ kind: 'final', answer: text, citations: [{ sourceRef: 'source' }] }));
          }

          if (revise) {
            revise = false;

            return message(JSON.stringify({ kind: 'revise', reason }));
          }

          return audited(text, 'source', text)(options);
        });

        const result = await drain(test);
        const payloads = test.review.args.map(([options]) => auditPayload(options));

        assert.equal(payloads.length, 4);
        assert.deepEqual(payloads.map(payload => payload.revisionReason), [undefined, undefined, reason, reason]);
        assert(!JSON.stringify(result.events).includes(reason));
        assert(test.decisions.every(decision => !Object.hasOwn(decision as object, 'revisionReason')));

        await drain(test);

        const nextExecution = test.review.args.slice(4).map(([options]) => auditPayload(options));

        assert.equal(nextExecution.length, 2);
        assert(nextExecution.every(payload => !Object.hasOwn(payload, 'revisionReason')));
      });
    }
  }

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`retains independent objective and quotation corrections through ${mode} revisions`, async () => {
      const test = fixture(mode);

      test.remainingTurns.value = 2;

      const shown = 'The observed article explains this substantial passage without any invented additional qualification.';
      const rejected = `The article states "${shown.replace('without', 'with')}"`;
      const corrected = `The article states "${shown}"`;

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'source', url: 'https://example.org/source', content: shown, observedKind: 'extracted_page' },
        ] });

      test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'source' }] })));

      test.review.onCall(1).resolves(message(JSON.stringify({ kind: 'revise', reason: 'missing_objective' })));

      test.review.onCall(2).resolves(message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'source' }] })));

      test.review.onCall(3).callsFake(audited(rejected, 'source', shown));

      test.review.onCall(4).resolves(message(JSON.stringify({ kind: 'final', answer: corrected, citations: [{ sourceRef: 'source' }] })));

      test.review.onCall(5).callsFake(audited(corrected, 'source', shown));

      const result = await drain(test);
      const payloads = test.review.args.map(([options]) => auditPayload(options));

      assert.deepEqual(payloads.map(payload => payload.revisionReason),
        [undefined, undefined, 'missing_objective', 'missing_objective', 'missing_objective', 'missing_objective']);
      assert.deepEqual(payloads.map(payload => payload.revisionGuidance),
        [undefined, undefined, undefined, undefined, 'quotation_integrity', 'quotation_integrity']);
      assert(!JSON.stringify(result.events).includes('missing_objective'));
      assert(!JSON.stringify(result.events).includes(rejected));
      assert(test.decisions.every(decision => Object.keys(decision as object).every(key => ['kind', 'instruction', 'message'].includes(key))));
    });
  }

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`enforces the selected provider's schema for both private phases on ${mode}`, async () => {
      const test = fixture(mode);

      test.provider.supportsStructuredOutput = () => true;

      const text = 'Actual shown text.';
      const sourceRef = 'source';

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [{ sourceRef, url: 'https://example.org/source',
          content: text, observedKind: 'extracted_page' }] });

      test.review.onFirstCall().resolves(message(JSON.stringify({ decision: {
          kind: 'final', answer: text, citations: [{ sourceRef }],
        } })));

      test.review.onSecondCall().callsFake((options: LLMResponseOptions) => message(JSON.stringify({
        decision: nativeAuditEnvelope(options, [auditSelection(options, text, sourceRef, text)]),
      })));

      const result = await drain(test);

      assert(JSON.stringify(result.message).includes(text));
      assert(!JSON.stringify(result).includes('decision'));
      assert.deepEqual(test.review.args.map(([options]) => options.outputSchema.name), ['web_answer_review', 'web_answer_audit']);
      assert(test.review.args.every(([options]) => options.requireCompleteOutput && options.tools.length === 0
        && options.settings === request.settings && options.model === request.model));
    });
  }

  it('rejects a schema-shaped forged source without emitting an answer', async () => {
    const test = fixture('stream');

    test.provider.supportsStructuredOutput = () => true;

    test.review.resolves(message(JSON.stringify({ decision: {
        kind: 'final', answer: 'Invented.', citations: [{ sourceRef: 'forged' }],
      } })));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledOnce(test.review);
    assert.deepEqual(test.decisions, []);
  });

  for (const mode of ['response', 'events', 'stream'] as const) {
    for (const phase of ['synthesis', 'audit'] as const) {
      it(`repairs completed ${phase} JSON once inside the existing ${mode} native allowance`, async () => {
        const test = fixture(mode);

        test.remainingTurns.value = 1;

        const text = 'Actual shown text.';
        const sourceRef = 'source';
        const url = 'https://example.org/source';

        test.prepareFinalCandidateReview.resolves({ ...context, evidence: [{ sourceRef, url, content: text,
            observedKind: 'extracted_page' }] });

        const synthesis = message(JSON.stringify({ kind: 'final', answer: text, citations: [{ sourceRef }] }));
        const invalid = message('```json\n{"kind":"continue","plan":{"kind":"open","sourceRef":"PRIVATE_FORGED"}}\n```\n**Reason:** PRIVATE_BAD_PROTOCOL');
        let next = 0;

        if (phase === 'audit') test.review.onCall(next++).resolves(synthesis);

        test.review.onCall(next++).resolves(invalid);

        test.review.onCall(next++).resolves(synthesis);

        test.review.onCall(next).callsFake(audited(text, sourceRef, text));

        const result = await drain(test);

        assert(JSON.stringify(result.message).includes(text));
        assert(!JSON.stringify(result).includes('PRIVATE_'));
        assert(!result.events.some(event => event.event === 'message.delta'));
        assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final']);
        assert.deepEqual(Object.keys(test.decisions[0] as object).sort(), ['instruction', 'kind']);

        const payloads = test.review.args.map(([options]) => auditPayload(options));
        const firstRepair = phase === 'audit' ? 2 : 1;

        assert(payloads.slice(0, firstRepair).every(payload => payload.revisionGuidance === undefined));
        assert(payloads.slice(firstRepair).every(payload => payload.revisionGuidance === 'strict_json'));
        assert(test.review.args.every(([options]) => options.requireCompleteOutput && options.settings === request.settings
          && options.tools.length === 0));
        assertOriginalEvidenceProjection(payloads.at(-1)!, JSON.parse(test.review.firstCall.args[0].messages[0].content[0].text));
      });
    }
  }

  it('fails closed on repeated completed protocol failures instead of retrying indefinitely', async () => {
    const test = fixture('stream');

    test.remainingTurns.value = 8;

    test.review.resolves(message('```json\n{"kind":"final"}\n```\nPRIVATE_TRAILING_TEXT'));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledTwice(test.review);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue']);
  });

  it('resets the one-use protocol repair and private guidance for a subsequent execution after failure', async () => {
    const test = fixture('response');
    const invalid = message('```json\n{"kind":"final"}\n```\nPRIVATE_TRAILING_TEXT');

    test.review.resolves(invalid);

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });

    test.review.resetHistory();

    test.review.resetBehavior();

    test.review.onCall(0).resolves(invalid);

    test.review.onCall(1).resolves(message(JSON.stringify({ kind: 'limitation', answer: 'No supporting evidence was returned.', citations: [] })));

    const result = await drain(test, { ...request, runId: 'next-run' });

    assert(JSON.stringify(result.message).includes('No supporting evidence was returned.'));
    assert.deepEqual(test.review.args.map(([options]) => auditPayload(options).revisionGuidance), [undefined, 'strict_json']);
  });

  for (const boundary of ['counter', 'tools', 'historical', 'cancellation', 'SQL authority'] as const) {
    it(`keeps completed protocol repair behind the ${boundary} boundary`, async () => {
      const test = fixture('stream');
      const controller = new AbortController();

      if (boundary === 'counter') test.remainingTurns.value = 0;

      test.prepareFinalCandidateReview.resolves({ ...context, ...(boundary === 'historical' ? { continuationAllowed: false } : {}) });

      test.review.callsFake(() => {
        if (boundary === 'cancellation') controller.abort();

        if (boundary === 'tools') test.policy.enabled = false;

        return message('```json\n{"kind":"continue"}\n```\nPRIVATE_TRAILING_TEXT');
      });

      if (boundary === 'SQL authority') test.prepareFinalCandidateReview.onCall(1).resolves(undefined);

      const completion = drain(test, { ...request, abortSignal: controller.signal });

      if (boundary === 'cancellation') await assert.rejects(completion);
      else await assert.rejects(completion, { code: boundary === 'SQL authority' ? 'web_authority_unavailable' : 'web_citation_unverified' });

      sinon.assert.calledOnce(test.review);
      assert.deepEqual(test.decisions, []);
    });
  }

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`reviews an unlinked candidate after accepted empty searches in ${mode} without leaking the draft or paying twice`, async () => {
      const test = fixture(mode);
      const result = await drain(test);

      assert.deepEqual(result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []), ['Keine passenden Belege gefunden.']);
      assert.deepEqual(result.message.content.filter(item => item.type !== 'text').map(item => item.type), ['reasoning_text', 'image']);
      assert.equal(result.message.id, 'answer');
      assert(!result.events.some(event => event.event === 'message.delta'));
      sinon.assert.calledOnce(test.review);
      assert(test.prepareCitationCorrection.args.every(args => args[4] !== true));

      const options = test.review.firstCall.args[0] as LLMResponseOptions;

      assert.equal(options.beforeFinalCandidate, undefined);
      assert.deepEqual(options.tools, []);
      assert.equal(options.requireCompleteOutput, true);
      assert.equal(options.settings, request.settings);
      assert(!options.instructions?.includes('GAIA persona'));

      const data = JSON.parse(options.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''));

      assert.deepEqual(data.userRequests, [request.messages[0].content[0].text]);
      assert.equal(data.latestUserRequest, request.messages[0].content[0].text);
    });
  }

  it('returns one parent-bound refinement, then reviews again inside the same execution', async () => {
    const test = fixture('stream');

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'neue sammlung erzeugen' } })));
    await drain(test);

    sinon.assert.calledTwice(test.review);

    const first = test.decisions[0] as { kind: string; instruction: string };

    assert.equal(first.kind, 'continue');
    assert.deepEqual(JSON.parse(first.instruction.split('Plan (JSON):\n')[1]), {
      tool: 'web_search', arguments: { query: 'neue sammlung erzeugen', basedOnInvocationId: 'search' },
    });

    const secondData = JSON.parse(test.review.secondCall.args[0].messages[0].content[0].text);

    assert.equal(secondData.continuationAllowed, true);
    assert(test.review.args.every(([options]) => !Object.hasOwn(auditPayload(options), 'revisionGuidance')));
    assert.deepEqual(Object.keys(first).sort(), ['instruction', 'kind']);
  });

  for (const allowance of [0, 1]) it(`recovers a rejected discovery follow plan only within the existing native allowance of ${allowance}`, async () => {
    const test = fixture('response');

    test.remainingTurns.value = allowance;

    test.prepareFinalCandidateReview.resolves({ ...context,
      sources: [{ sourceRef: 'discovery', observedKind: 'search_result', links: [] }] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'continue',
      plan: { kind: 'follow_link', sourceRef: 'discovery', linkId: 'invented-open' } })));

    if (!allowance) {
      await assert.rejects(drain(test), { code: 'web_citation_unverified' });
      sinon.assert.calledOnce(test.review);
      assert.deepEqual(test.decisions, []);

      return;
    }

    await drain(test);

    sinon.assert.calledTwice(test.review);

    const feedback = test.decisions[0] as { kind: string; instruction: string };

    assert.equal(feedback.kind, 'continue');
    assert(feedback.instruction.includes('web_open'));
    assert(!feedback.instruction.includes('invented-open'));
    assert(!feedback.instruction.includes('Plan (JSON):'));

    const second = JSON.parse(test.review.secondCall.args[0].messages[0].content[0].text);

    assert.equal(second.continuationAllowed, false);
  });

  it('does not review a greeting without accepted managed activity', async () => {
    const test = fixture('response');

    test.prepareFinalCandidateReview.resolves(undefined);

    const result = await drain(test);

    assert(result.message.content.some(item => item.type === 'text' && item.text === 'Unsupported answer from memory.'));
    sinon.assert.notCalled(test.review);
  });

  it('grounds the exact synthesized final once and retains selected-source rendering and original message identity', async () => {
    const test = fixture('events');
    const url = 'https://example.org/source';

    test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [url, 'https://example.org/private-inventory'], evidence: [
        { sourceRef: 'source', url, content: 'Actual shown text.', observedKind: 'extracted_page' },
      ] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: 'Supported answer.', citations: [{ sourceRef: 'source' }] })));

    test.review.onSecondCall().callsFake(audited('Supported answer.', 'source', 'Actual shown text.'));

    const result = await drain(test);
    const selected = auditPayload(test.review.secondCall.args[0]).draftSpans.find(span => span.text.trim() === 'Supported answer.');

    assert(selected);
    assert(result.message.content.some(item => item.type === 'text' && item.text === `${selected.text}\n\n[example.org](<${url}>)`));
    assert.equal(result.message.id, 'answer');
    sinon.assert.calledTwice(test.review);

    const payload = JSON.stringify(test.review.firstCall.args[0].messages);

    assert(!payload.includes('private-inventory'));

    const grounding = test.review.secondCall.args[0] as LLMResponseOptions;

    assert.equal(grounding.beforeFinalCandidate, undefined);
    assert.deepEqual(grounding.tools, []);
    assert.equal(grounding.outputFormat, 'json_object');
    assert.equal(grounding.requireCompleteOutput, true);

    const groundingPayload = JSON.parse(grounding.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''));

    assert(groundingPayload.draftSpans.some((span: { text: string }) => span.text.trim() === 'Supported answer.'));
    assertOriginalEvidenceProjection(groundingPayload, JSON.parse(test.review.firstCall.args[0].messages[0].content[0].text));

    assert(!JSON.stringify(groundingPayload).includes('private-inventory'));
    assert(test.prepareCitationCorrection.args.every(args => args[4] !== true));
  });

  for (const kind of ['empty limitation', 'revision', 'assessed gap'] as const) {
    it(`returns an audit ${kind} to the existing native turn before a new synthesis and source-bound audit`, async () => {
      const test = fixture('events');

      test.remainingTurns.value = 1;

      const url = 'https://example.org/article';
      const publication = 'The article was published October 22, 2026.';
      const event = 'The experiment occurred in March 2026, before publication.';
      const revision = kind !== 'empty limitation';
      const corrected = revision ? `${publication} ${event}` : 'No he podido verificar la fecha del acontecimiento en el pasaje consultado.';

      test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [url], evidence: [
          { sourceRef: 'article', url, observedKind: 'extracted_page', content: revision ? `${publication} ${event}` : publication },
        ] });

      test.review.onCall(0).resolves(message(JSON.stringify({ kind: revision ? 'final' : 'limitation',
        answer: revision ? publication : 'No he encontrado un artículo que permita verificar todas las fechas solicitadas.', citations: [{ sourceRef: 'article' }] })));

      test.review.onCall(1).resolves(message(JSON.stringify(kind === 'revision'
        ? { kind: 'revise', reason: 'missing_objective' }
        : { kind: 'limitation', blocks: [], stop: { reason: 'no_useful_path', detail: 'PRIVATE_EMPTY_AUDIT_REASON' } })));

      if (kind === 'assessed gap') test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
        const value = auditedEnvelope(options, [auditSelection(options, publication, 'article', publication)]);

        value.assessment.requests = value.assessment.requests.map(item => ({ ...item, status: 'unresolved', draftSpanIds: [],
          basis: 'PRIVATE: the compound request also needs event timing.' }));

        return message(JSON.stringify(value));
      });

      test.review.onCall(2).resolves(message(JSON.stringify({ kind: revision ? 'final' : 'limitation',
        answer: corrected, citations: [{ sourceRef: 'article' }] })));

      test.review.onCall(3).callsFake((options: LLMResponseOptions) => message(JSON.stringify(auditedEnvelope(options, revision
        ? [auditSelection(options, publication, 'article', publication), auditSelection(options, event, 'article', event)]
        : [auditSelection(options, corrected, 'article', publication)], revision ? 'final' : 'limitation', {
        ...(kind === 'empty limitation' ? { stop: { reason: 'scope_or_limit', detail: 'Only the retained article is available.' } } : {}),
      }))));

      const result = await drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text',
            text: 'Verify the publication date and distinguish it from the reported experiment date.' }] }] });
      const rendered = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');

      assert(rendered.includes(revision ? event : corrected));
      assert(rendered.includes(url));
      assert(!rendered.includes('PRIVATE_EMPTY_AUDIT_REASON'));
      assert(!rendered.includes('PRIVATE:'));
      assert(!rendered.includes('private audit'));
      assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final']);
      assert.equal(test.review.callCount, 4);

      const payloads = test.review.args.map(([options]) => JSON.parse((options as LLMResponseOptions).messages[0].content
        .flatMap(item => item.type === 'text' ? [item.text] : []).join('')));

      assert.deepEqual(payloads.map(payload => payload.continuationAllowed), [true, true, false, false]);
      assert(payloads.every(payload => !Object.hasOwn(payload, 'revisionGuidance')));
      assertOriginalEvidenceProjection(payloads[1], payloads[0]);
      assertOriginalEvidenceProjection(payloads[3], payloads[2]);

      assert(test.prepareCitationCorrection.args.every(args => args[4] !== true));
    });

    for (const boundary of ['counter', 'tools', 'historical', 'cancellation', 'SQL authority'] as const) {
      it(`does not recover an audit ${kind} after ${boundary} forbids native continuation`, async () => {
        const test = fixture('stream');
        const controller = new AbortController();

        if (boundary === 'counter') test.remainingTurns.value = 0;

        test.prepareFinalCandidateReview.resolves({ ...context,
          ...(boundary === 'historical' ? { continuationAllowed: false } : {}), evidence: [
            { sourceRef: 'source', url: 'https://example.org/source', content: 'Actual shown text.', observedKind: 'extracted_page' },
          ] });

        test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: 'Actual shown text.', citations: [{ sourceRef: 'source' }] })));

        test.review.onSecondCall().callsFake(async () => {
          if (boundary === 'cancellation') controller.abort();

          if (boundary === 'tools') test.policy.enabled = false;

          return message(JSON.stringify(kind === 'revision' ? { kind: 'revise', reason: 'missing_objective' }
            : { kind: 'limitation', blocks: [], stop: { reason: 'no_useful_path', detail: 'No selected draft spans.' } }));
        });

        if (boundary === 'SQL authority') test.prepareFinalCandidateReview.onCall(3).resolves(undefined);

        const completion = drain(test, { ...request, abortSignal: controller.signal });

        if (boundary === 'cancellation') await assert.rejects(completion);
        else await assert.rejects(completion, { code: boundary === 'SQL authority' ? 'web_authority_unavailable' : 'web_citation_unverified' });

        sinon.assert.calledTwice(test.review);
        assert.deepEqual(test.decisions, []);
      });
    }
  }

  for (const mode of ['response', 'events', 'stream'] as const) {
    it(`revises an accepted audit with an unobserved quotation inside the existing ${mode} native turn`, async () => {
      const test = fixture(mode);

      test.remainingTurns.value = 1;

      const url = 'https://example.org/publication';
      const shown = 'Published: October 22 2026 at 10:30 AM Eastern Time.';
      const rejected = `The header states "${shown.replace('22 2026', '22, 2026')}"`;
      const corrected = 'The article was published October 22 2026 at 10:30 AM Eastern Time.';

      test.draft.text = rejected;

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'publication', url, content: shown, observedKind: 'extracted_page' },
        ] });

      test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'publication' }] })));

      test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
        test.draft.text = corrected;

        return audited(rejected, 'publication', shown)(options);
      });

      test.review.onCall(2).resolves(message(JSON.stringify({ kind: 'final', answer: corrected, citations: [{ sourceRef: 'publication' }] })));

      test.review.onCall(3).callsFake(audited(corrected, 'publication', shown));

      const result = await drain(test);
      const rendered = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');

      assert(rendered.includes(corrected));
      assert(rendered.includes(url));
      assert(!rendered.includes(rejected));
      assert(!JSON.stringify(result.events).includes(rejected));
      assert(!result.events.some(event => event.event === 'message.delta'));
      assert.equal(result.message.id, 'answer');
      assert.deepEqual(result.message.content.filter(item => item.type !== 'text').map(item => item.type), ['reasoning_text', 'image']);
      assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final']);

      const feedback = test.decisions[0] as { instruction: string };

      assert.deepEqual(Object.keys(feedback).sort(), ['instruction', 'kind']);
      assert(!feedback.instruction.includes(rejected));
      assert(!feedback.instruction.includes('Plan (JSON)'));
      assert.equal(test.review.callCount, 4);

      const payloads = test.review.args.map(([options]) => JSON.parse((options as LLMResponseOptions).messages[0].content
        .flatMap(item => item.type === 'text' ? [item.text] : []).join('')));

      assert.deepEqual(payloads.map(payload => payload.continuationAllowed), [true, true, false, false]);
      assert.deepEqual(payloads.map(payload => Object.hasOwn(payload, 'draftSpans')), [false, true, false, true]);
      assert.deepEqual(payloads.map(payload => payload.revisionGuidance), [undefined, undefined, 'quotation_integrity', 'quotation_integrity']);
      assert(payloads.slice(0, 2).every(payload => !Object.hasOwn(payload, 'revisionGuidance')));
      assertOriginalEvidenceProjection(payloads[1], payloads[0]);
      assertOriginalEvidenceProjection(payloads[3], payloads[2]);

      assert(test.prepareFinalCandidateReview.args.some(args => args[1] === corrected));
      assert(test.prepareCitationCorrection.args.every(args => args[4] !== true));
    });
  }

  it('resets private quotation guidance for a new provider execution', async () => {
    const test = fixture('response');

    test.remainingTurns.value = 1;

    const shown = 'Published: October 22 2026 at 10:30 AM Eastern Time.';
    const rejected = `The header states "${shown.replace('22 2026', '22, 2026')}"`;
    const corrected = `The header states "${shown}"`;

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'publication', url: 'https://example.org/publication', content: shown, observedKind: 'extracted_page' },
      ] });

    test.review.callsFake((options: LLMResponseOptions) => Object.hasOwn(auditPayload(options), 'draftSpans')
      ? audited(corrected, 'publication', shown)(options)
      : message(JSON.stringify({ kind: 'final', answer: corrected, citations: [{ sourceRef: 'publication' }] })));

    test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'publication' }] })));

    test.review.onCall(1).callsFake(audited(rejected, 'publication', shown));
    await drain(test);
    await drain(test);

    assert.equal(test.review.callCount, 6);

    const payloads = test.review.args.map(([options]) => auditPayload(options));

    assert.deepEqual(payloads.map(payload => payload.revisionGuidance),
      [undefined, undefined, 'quotation_integrity', 'quotation_integrity', undefined, undefined]);
    assert(payloads.slice(4).every(payload => !Object.hasOwn(payload, 'revisionGuidance')));
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final', 'final']);
    assert.deepEqual(Object.keys(test.decisions[0] as object).sort(), ['instruction', 'kind']);
  });

  it('keeps private quotation guidance isolated between concurrent provider executions', async () => {
    const test = fixture('response');

    test.remainingTurns.value = 1;

    const shown = 'Published: October 22 2026 at 10:30 AM Eastern Time.';
    const rejected = `The header states "${shown.replace('22 2026', '22, 2026')}"`;
    const corrected = `The header states "${shown}"`;

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'publication', url: 'https://example.org/publication', content: shown, observedKind: 'extracted_page' },
      ] });

    let pauseFirst!: () => void;
    let releaseFirst!: () => void;
    const paused = new Promise<void>(resolve => { pauseFirst = resolve; });
    const released = new Promise<void>(resolve => { releaseFirst = resolve; });
    let firstSynthesis = true;

    test.review.callsFake(async (options: LLMResponseOptions) => {
      const payload = auditPayload(options);

      if (Object.hasOwn(payload, 'draftSpans')) {
        const selected = payload.draftSpans.some(span => span.text.trim() === rejected) ? rejected : corrected;

        return audited(selected, 'publication', shown)(options);
      }

      const firstExecution = payload.latestUserRequest.startsWith('First execution');

      if (firstExecution && firstSynthesis) {
        firstSynthesis = false;

        return message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'publication' }] }));
      }

      if (firstExecution) {
        pauseFirst();
        await released;
      }

      return message(JSON.stringify({ kind: 'final', answer: corrected, citations: [{ sourceRef: 'publication' }] }));
    });

    const execution = (text: string) => drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text', text }] }] });
    const first = execution('First execution: verify the publication date.');

    try {
      await paused;
      await execution('Second execution: verify the publication date.');

      const secondPayloads = test.review.args.map(([options]) => auditPayload(options))
        .filter(payload => payload.latestUserRequest.startsWith('Second execution'));

      assert.equal(secondPayloads.length, 2);
      assert(secondPayloads.every(payload => !Object.hasOwn(payload, 'revisionGuidance')));
    } finally { releaseFirst(); }

    await first;

    const firstPayloads = test.review.args.map(([options]) => auditPayload(options))
      .filter(payload => payload.latestUserRequest.startsWith('First execution'));

    assert.deepEqual(firstPayloads.map(payload => payload.revisionGuidance),
      [undefined, undefined, 'quotation_integrity', 'quotation_integrity']);
    assert.equal(test.review.callCount, 6);
    assert(test.decisions.filter(item => (item as { kind: string }).kind === 'continue')
      .every(item => Object.keys(item as object).sort().join(',') === 'instruction,kind'));
  });

  it('rejects repeated unobserved quotations when the shared native allowance is exhausted', async () => {
    const test = fixture('stream');

    test.remainingTurns.value = 1;

    const shown = 'Published: October 22 2026 at 10:30 AM Eastern Time.';
    const rejected = `The header states "${shown.replace('22 2026', '22, 2026')}"`;

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'publication', url: 'https://example.org/publication', content: shown, observedKind: 'extracted_page' },
      ] });

    test.review.callsFake((options: LLMResponseOptions) => Object.hasOwn(auditPayload(options), 'draftSpans')
      ? audited(rejected, 'publication', shown)(options)
      : message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'publication' }] })));

    const events: LLMExecutionEvent[] = [];

    await assert.rejects(async () => {
      for await (const event of test.service.executeEvents(request)) events.push(event);
    }, { code: 'web_citation_unverified' });
    assert.equal(test.review.callCount, 4);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue']);
    assert(!events.some(event => event.event === 'message.completed' || event.event === 'message.delta'));
    assert(!JSON.stringify(events).includes(rejected));

    const allowed = test.review.args.map(([options]) => Reflect.get(auditPayload(options), 'continuationAllowed'));

    assert.deepEqual(allowed, [true, true, false, false]);
  });

  for (const boundary of ['counter', 'tools', 'historical', 'cancellation', 'SQL authority'] as const) {
    it(`keeps quote-only audit revision behind the ${boundary} boundary`, async () => {
      const test = fixture('stream');
      const controller = new AbortController();

      if (boundary === 'counter') test.remainingTurns.value = 0;

      const shown = 'Published: October 22 2026 at 10:30 AM Eastern Time.';
      const rejected = `The header states "${shown.replace('22 2026', '22, 2026')}"`;

      test.prepareFinalCandidateReview.resolves({ ...context,
        ...(boundary === 'historical' ? { continuationAllowed: false } : {}), evidence: [
          { sourceRef: 'publication', url: 'https://example.org/publication', content: shown, observedKind: 'extracted_page' },
        ] });

      test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'publication' }] })));

      test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
        if (boundary === 'cancellation') controller.abort();

        if (boundary === 'tools') test.policy.enabled = false;

        return audited(rejected, 'publication', shown)(options);
      });

      if (boundary === 'SQL authority') test.prepareFinalCandidateReview.onCall(3).resolves(undefined);

      const completion = drain(test, { ...request, abortSignal: controller.signal });

      if (boundary === 'cancellation') await assert.rejects(completion);
      else await assert.rejects(completion, { code: boundary === 'SQL authority' ? 'web_authority_unavailable' : 'web_citation_unverified' });

      sinon.assert.calledTwice(test.review);
      assert.deepEqual(test.decisions, []);
    });
  }

  for (const name of ['unknown draft ID', 'unknown evidence ID', 'model-written prose', 'model-written quotation'] as const) {
    it(`rejects a private audit with ${name} before publishing the terminal answer`, async () => {
      const test = fixture('events');

      test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
          { sourceRef: 'source', url: 'https://example.org/source', content: 'Actual shown text.', observedKind: 'extracted_page' },
        ] });

      test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: 'Actual shown text.', citations: [{ sourceRef: 'source' }] })));

      test.review.onSecondCall().callsFake((options: LLMResponseOptions) => {
        const block = auditSelection(options, 'Actual shown text.', 'source', 'Actual shown text.');
        const invalid = name === 'unknown draft ID' ? { ...block, draftSpanId: 'unrecorded-draft' }
          : name === 'unknown evidence ID' ? { ...block, evidenceSpanId: 'unrecorded-evidence' }
            : name === 'model-written prose' ? { ...block, text: 'Rewritten answer.' }
              : { ...block, quote: 'This quote was never shown.' };
        const envelope = auditedEnvelope(options, [block]);

        return message(JSON.stringify({ ...envelope, blocks: [invalid] }));
      });

      await assert.rejects(drain(test), { code: 'web_citation_unverified' });
      sinon.assert.calledTwice(test.review);
      assert.deepEqual(test.decisions, []);
    });
  }

  it('accepts quote-bound exact draft spans with the same original authority', async () => {
    const test = fixture('stream');
    const url = 'https://example.org/article';
    const publication = 'The article was published October 21, 2026.';
    const event = 'The event occurred earlier in the year.';

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'article', url, content: `${publication} ${event}`, observedKind: 'extracted_page' },
      ] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: `${publication} ${event}`, citations: [{ sourceRef: 'article' }] })));

    test.review.onSecondCall().callsFake((options: LLMResponseOptions) => message(JSON.stringify(auditedEnvelope(options, [
      auditSelection(options, publication, 'article', publication), auditSelection(options, event, 'article', event),
    ]))));

    const userText = 'Verify the original publication date. Distinguish it from the event date.';
    const result = await drain(test, { ...request, messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }] });
    const finalText = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');

    assert(finalText.includes(publication));
    assert(finalText.includes(event));
    assert(finalText.includes(url));

    const payload = JSON.parse(test.review.secondCall.args[0].messages[0].content[0].text);

    assert(payload.draftSpans.some((span: { text: string }) => span.text.trim() === publication));
    assert(payload.draftSpans.some((span: { text: string }) => span.text.trim() === event));
    assertOriginalEvidenceProjection(payload, JSON.parse(test.review.firstCall.args[0].messages[0].content[0].text));

    sinon.assert.calledTwice(test.review);
    assert.equal(result.message.id, 'answer');
  });

  (['response', 'events', 'stream'] as const).forEach(mode => {
    it(`repairs an unwitnessed shown URL before audit in the bounded ${mode} native loop`, async () => {
      const test = fixture(mode);

      test.provider.supportsStructuredOutput = () => true;

      test.remainingTurns.value = 1;

      const startUrl = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/flatMap';
      const targetUrl = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
      const rejected = `<${startUrl}> Die [map()-Dokumentation](<${targetUrl}>) beschreibt ein neues Array.`;
      const startingPoint = `Ausgangspunkt: <${startUrl}>`;
      const explanation = `Die [map()-Dokumentation](<${targetUrl}>) beschreibt ein neues Array.`;
      const corrected = `${startingPoint}\n\n${explanation}`;

      test.draft.text = rejected;

      test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [startUrl, targetUrl], evidence: [
          { sourceRef: 'flatmap', url: startUrl, content: 'Array.prototype.flatMap()', observedKind: 'extracted_page' },
          { sourceRef: 'map', url: targetUrl, content: 'Die map() Methode erstellt ein neues Array.', observedKind: 'extracted_page' },
        ] });

      test.review.onCall(0).callsFake(() => {
        test.draft.text = corrected;

        return message(JSON.stringify({ decision: { kind: 'final', answer: rejected, citations: [{ sourceRef: 'map' }] } }));
      });

      test.review.onCall(1).resolves(message(JSON.stringify({ decision: { kind: 'final', answer: corrected,
          citations: [{ sourceRef: 'flatmap' }, { sourceRef: 'map' }] } })));

      test.review.onCall(2).callsFake((options: LLMResponseOptions) => message(JSON.stringify({ decision: nativeAuditEnvelope(options, [
          auditSelection(options, startingPoint, 'flatmap', 'Array.prototype.flatMap()'),
          auditSelection(options, explanation, 'map', 'Die map() Methode erstellt ein neues Array.'),
        ]) })));

      const result = await drain(test);
      const rendered = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');

      assert(rendered.includes(startingPoint));
      assert(rendered.includes(explanation));
      assert(!JSON.stringify(result.events).includes(rejected));
      assert(!result.events.some(event => event.event === 'message.delta'));
      assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final']);

      const feedback = test.decisions[0] as { instruction: string };

      assert.deepEqual(Object.keys(feedback).sort(), ['instruction', 'kind']);
      assert(feedback.instruction.includes('no selected citation witness'));
      assert(!feedback.instruction.includes(startUrl));
      assert(!feedback.instruction.includes(targetUrl));
      assert(!feedback.instruction.includes('Plan (JSON)'));
      assert.equal(test.review.callCount, 3);

      const payloads = test.review.args.map(([options]) => auditPayload(options));

      assert.deepEqual(payloads.map(payload => payload.continuationAllowed), [true, false, false]);
      assert.deepEqual(payloads.map(payload => Object.hasOwn(payload, 'draftSpans')), [false, false, true]);
      assert.deepEqual(test.review.args.map(([options]) => options.outputSchema.name), ['web_answer_review', 'web_answer_review', 'web_answer_audit']);
      assert(test.review.args.every(([options]) => options.requireCompleteOutput && options.tools.length === 0 && options.settings === request.settings));
      assertOriginalEvidenceProjection(payloads[2], JSON.parse(test.review.secondCall.args[0].messages[0].content[0].text));
    });
  });

  it('rejects a repeated unwitnessed shown URL when the original native allowance runs out, without auditing either synthesis', async () => {
    const test = fixture('events');

    test.remainingTurns.value = 1;

    const other = 'https://example.org/other';
    const url = 'https://example.org/source';

    test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [url, other], evidence: [
        { sourceRef: 'source', url, content: 'Shown source.', observedKind: 'extracted_page' },
        { sourceRef: 'other', url: other, content: 'Shown starting page.', observedKind: 'extracted_page' },
      ] });

    test.review.resolves(message(JSON.stringify({ kind: 'final', answer: `<${other}> Source [link](<${url}>).`, citations: [{ sourceRef: 'source' }] })));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledTwice(test.review);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue']);
    assert(test.review.args.every(([options]) => !Object.hasOwn(auditPayload(options), 'draftSpans')));
  });

  (['counter', 'tools', 'historical', 'cancellation', 'SQL authority'] as const).forEach(boundary => {
    it(`does not repair a missing synthesis witness after ${boundary} forbids continuation`, async () => {
      const test = fixture('stream');
      const controller = new AbortController();

      if (boundary === 'counter') test.remainingTurns.value = 0;

      const other = 'https://example.org/other';
      const url = 'https://example.org/source';

      test.prepareFinalCandidateReview.resolves({ ...context, ...(boundary === 'historical' ? { continuationAllowed: false } : {}),
        managedUrls: [url, other], evidence: [
          { sourceRef: 'source', url, content: 'Shown source.', observedKind: 'extracted_page' },
          { sourceRef: 'other', url: other, content: 'Shown starting page.', observedKind: 'extracted_page' },
        ] });

      test.review.callsFake(() => {
        if (boundary === 'cancellation') controller.abort();

        if (boundary === 'tools') test.policy.enabled = false;

        return message(JSON.stringify({ kind: 'final', answer: `<${other}> Source [link](<${url}>).`, citations: [{ sourceRef: 'source' }] }));
      });

      if (boundary === 'SQL authority') test.prepareFinalCandidateReview.onCall(1).resolves(undefined);

      const completion = drain(test, { ...request, abortSignal: controller.signal });

      if (boundary === 'cancellation') await assert.rejects(completion);
      else await assert.rejects(completion, { code: boundary === 'SQL authority' ? 'web_authority_unavailable' : 'web_citation_unverified' });

      sinon.assert.calledOnce(test.review);
      assert.deepEqual(test.decisions, []);
    });
  });

  it('does not treat a fresh authority read as evidence that was shown to the rejected synthesis', async () => {
    const test = fixture('events');
    const other = 'https://example.org/other';
    const url = 'https://example.org/source';
    const source = { sourceRef: 'source', url, content: 'Shown source.', observedKind: 'extracted_page' };
    const original = { ...context, managedUrls: [url, other], evidence: [source] };

    test.prepareFinalCandidateReview.onCall(0).resolves(original);

    test.prepareFinalCandidateReview.resolves({ ...original, evidence: [source,
        { sourceRef: 'new-after-await', url: other, content: 'Not shown before the model await.', observedKind: 'extracted_page' },
      ] });

    test.review.resolves(message(JSON.stringify({ kind: 'final', answer: `<${other}> Source [link](<${url}>).`, citations: [{ sourceRef: 'source' }] })));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledOnce(test.review);
    assert.deepEqual(test.decisions, []);
  });

  it('still rejects an unobserved user-visible quotation after correcting only its first-pass citation witnesses', async () => {
    const test = fixture('events');

    test.remainingTurns.value = 1;

    const other = 'https://example.org/starting-page';
    const url = 'https://example.org/publication';
    const shown = 'Published October 22, 2026 at 8:00 AM Eastern Time';
    const startingPoint = `Starting page: <${other}>`;
    const quotation = `The header states "Published October 22, 2026, at 8:00 AM Eastern Time" [article](<${url}>).`;
    const rejected = `${startingPoint} ${quotation}`;
    const correctedCitations = `${startingPoint}\n\n${quotation}`;

    test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [url, other], evidence: [
        { sourceRef: 'publication', url, content: shown, observedKind: 'extracted_page' },
        { sourceRef: 'starting', url: other, content: 'The actual starting page.', observedKind: 'extracted_page' },
      ] });

    test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'publication' }] })));

    test.review.onCall(1).resolves(message(JSON.stringify({ kind: 'final', answer: correctedCitations,
      citations: [{ sourceRef: 'starting' }, { sourceRef: 'publication' }] })));

    test.review.onCall(2).callsFake((options: LLMResponseOptions) => message(JSON.stringify(auditedEnvelope(options, [
      auditSelection(options, startingPoint, 'starting', 'The actual starting page.'),
      auditSelection(options, quotation, 'publication', shown),
    ]))));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    assert.equal(test.review.callCount, 3);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue']);
  });

  (['response', 'events', 'stream'] as const).forEach(mode => {
    it(`revises a known cross-source selection in the bounded ${mode} native loop without publishing it`, async () => {
      const test = fixture(mode);

      test.remainingTurns.value = 1;

      const firstUrl = 'https://example.org/first';
      const secondUrl = 'https://example.org/second';
      const rejected = `Starting page <${firstUrl}> and [source B](<${secondUrl}>) describe source B facts.`;
      const firstPoint = `Source A facts [source A](<${firstUrl}>).`;
      const secondPoint = `Source B facts [source B](<${secondUrl}>).`;
      const corrected = `${firstPoint}\n\n${secondPoint}`;

      test.draft.text = rejected;

      test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [firstUrl, secondUrl], evidence: [
          { sourceRef: 'first', url: firstUrl, content: 'Source A facts.', observedKind: 'extracted_page' },
          { sourceRef: 'second', url: secondUrl, content: 'Source B facts.', observedKind: 'extracted_page' },
        ] });

      test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'final', answer: rejected, citations: [{ sourceRef: 'first' }, { sourceRef: 'second' }] })));

      test.review.onCall(1).callsFake((options: LLMResponseOptions) => {
        test.draft.text = corrected;

        return audited(rejected, 'second', 'Source B facts.')(options);
      });

      test.review.onCall(2).resolves(message(JSON.stringify({ kind: 'final', answer: corrected, citations: [{ sourceRef: 'first' }, { sourceRef: 'second' }] })));

      test.review.onCall(3).callsFake((options: LLMResponseOptions) => message(JSON.stringify(auditedEnvelope(options, [
        auditSelection(options, firstPoint, 'first', 'Source A facts.'), auditSelection(options, secondPoint, 'second', 'Source B facts.'),
      ]))));

      const result = await drain(test);
      const rendered = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');

      assert(rendered.includes(firstPoint));
      assert(rendered.includes(secondPoint));
      assert(!JSON.stringify(result.events).includes(rejected));
      assert(!result.events.some(event => event.event === 'message.delta'));
      assert.equal(result.message.id, 'answer');
      assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final']);

      const feedback = test.decisions[0] as { instruction: string };

      assert.deepEqual(Object.keys(feedback).sort(), ['instruction', 'kind']);
      assert(feedback.instruction.includes('separate source-bound points'));
      assert(!feedback.instruction.includes(firstUrl));
      assert(!feedback.instruction.includes(secondUrl));
      assert(!feedback.instruction.includes(rejected));
      assert(!feedback.instruction.includes('Plan (JSON)'));
      assert.equal(test.review.callCount, 4);

      const payloads = test.review.args.map(([options]) => auditPayload(options));

      assert.deepEqual(payloads.map(payload => payload.continuationAllowed), [true, true, false, false]);
      assert(payloads.every(payload => payload.revisionGuidance === undefined));
      assertOriginalEvidenceProjection(payloads[1], JSON.parse(test.review.firstCall.args[0].messages[0].content[0].text));
      assertOriginalEvidenceProjection(payloads[3], JSON.parse(test.review.thirdCall.args[0].messages[0].content[0].text));

      assert(test.prepareCitationCorrection.args.every(args => args[4] !== true));
    });
  });

  it('never publishes repeated cross-source borrowing when the original native allowance is exhausted', async () => {
    const test = fixture('events');

    test.remainingTurns.value = 1;

    const firstUrl = 'https://example.org/first';
    const secondUrl = 'https://example.org/second';
    const draft = `Source A facts [source A](${firstUrl}).`;

    test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [firstUrl, secondUrl], evidence: [
        { sourceRef: 'first', url: firstUrl, content: 'Source A facts.', observedKind: 'extracted_page' },
        { sourceRef: 'second', url: secondUrl, content: 'Source B facts.', observedKind: 'extracted_page' },
      ] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: draft, citations: [{ sourceRef: 'first' }] })));

    test.review.onSecondCall().callsFake(audited(draft, 'second', 'Source B facts.'));

    test.review.onCall(2).resolves(message(JSON.stringify({ kind: 'final', answer: draft, citations: [{ sourceRef: 'first' }] })));

    test.review.onCall(3).callsFake(audited(draft, 'second', 'Source B facts.'));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    assert.equal(test.review.callCount, 4);
    assert.equal(test.decisions.length, 1);
    assert.equal((test.decisions[0] as { kind: string }).kind, 'continue');
  });

  it('rejects a later forged witness before a known cross-source selection can receive native feedback', async () => {
    const test = fixture('events');
    const firstUrl = 'https://example.org/first';
    const secondUrl = 'https://example.org/second';
    const firstPoint = `Source A facts [source A](<${firstUrl}>).`;
    const secondPoint = `Source B facts [source B](<${secondUrl}>).`;
    const draft = `${firstPoint}\n\n${secondPoint}`;

    test.prepareFinalCandidateReview.resolves({ ...context, managedUrls: [firstUrl, secondUrl], evidence: [
        { sourceRef: 'first', url: firstUrl, content: 'Source A facts.', observedKind: 'extracted_page' },
        { sourceRef: 'second', url: secondUrl, content: 'Source B facts.', observedKind: 'extracted_page' },
      ] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: draft, citations: [{ sourceRef: 'first' }, { sourceRef: 'second' }] })));

    test.review.onSecondCall().callsFake((options: LLMResponseOptions) => {
      const first = auditSelection(options, firstPoint, 'second', 'Source B facts.');
      const later = auditSelection(options, secondPoint, 'second', 'Source B facts.');

      return message(JSON.stringify(auditedEnvelope(options, [first, { ...later, evidenceSpanId: 'forged' }])));
    });

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledTwice(test.review);
    assert.deepEqual(test.decisions, []);
  });

  for (const [name, draft, rewritten] of [
    ['a new Chinese-language answer', 'The publication date is unverified.', '无法核实发布日期。'],
    ['new exclusivity wording', 'The domains are maintained for documentation purposes.', 'The domains are maintained exclusively for documentation purposes.'],
  ]) it(`rejects an audit introducing ${name} despite an actual source quotation`, async () => {
    const test = fixture('events');

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'source', url: 'https://example.org/source', content: draft, observedKind: 'extracted_page' },
      ] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: draft, citations: [{ sourceRef: 'source' }] })));

    test.review.onSecondCall().callsFake((options: LLMResponseOptions) => {
      const block = auditSelection(options, draft, 'source', draft);

      return message(JSON.stringify({ ...auditedEnvelope(options, [block]), blocks: [{ ...block, text: rewritten }] }));
    });

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledTwice(test.review);
    assert.deepEqual(test.decisions, []);
  });

  it('removes an unsupported draft sentence by retaining an exact supported span', async () => {
    const test = fixture('stream');
    const url = 'https://example.org/domains';
    const supported = 'The domains are maintained for documentation purposes.';
    const unsupported = 'They are exclusively for documentation.';

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'domains', url, content: supported, observedKind: 'extracted_page' },
      ] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: `${supported} ${unsupported}`, citations: [{ sourceRef: 'domains' }] })));

    test.review.onSecondCall().callsFake(audited(supported, 'domains', supported));

    const result = await drain(test);
    const finalText = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');
    const selected = auditPayload(test.review.secondCall.args[0]).draftSpans.find(span => span.text.trim() === supported);

    assert(selected);
    assert.equal(finalText, `${selected.text}\n\n[example.org](<${url}>)`);
    assert(!finalText.includes(unsupported));

    const payload = JSON.parse(test.review.secondCall.args[0].messages[0].content[0].text);

    assert(payload.draftSpans.some((span: { text: string }) => span.text.trim() === supported));
    assert(payload.draftSpans.some((span: { text: string }) => span.text.trim() === unsupported));
    assertOriginalEvidenceProjection(payload, JSON.parse(test.review.firstCall.args[0].messages[0].content[0].text));

    assert.equal(result.message.id, 'answer');
    sinon.assert.calledTwice(test.review);
  });

  for (const boundary of ['cancellation', 'SQL authority'] as const) it(`rejects a valid quote-bound audit after losing ${boundary}`, async () => {
    const test = fixture('stream');
    const controller = new AbortController();
    const observed = { ...context, evidence: [
        { sourceRef: 'source', url: 'https://example.org/source', content: 'Actual shown text.', observedKind: 'extracted_page' as const },
      ] };

    test.prepareFinalCandidateReview.resolves(observed);

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: 'Actual shown text.', citations: [{ sourceRef: 'source' }] })));

    test.review.onSecondCall().callsFake(async (options: LLMResponseOptions) => {
      if (boundary === 'cancellation') controller.abort();

      return audited('Actual shown text.', 'source', 'Actual shown text.')(options);
    });

    if (boundary === 'SQL authority') test.prepareFinalCandidateReview.onCall(3).resolves(undefined);

    const completion = drain(test, { ...request, abortSignal: controller.signal });

    if (boundary === 'SQL authority') await assert.rejects(completion, { code: 'web_authority_unavailable' });
    else {
      await assert.rejects(completion);
      assert.equal(controller.signal.aborted, true);
    }

    sinon.assert.calledTwice(test.review);
    assert.deepEqual(test.decisions, []);
  });

  it('grounds a historical cited factual claim without allowing new retrieval or another native finalization review', async () => {
    const test = fixture('events');
    const url = 'https://example.org/historical';

    test.draft.text = `RFC 9110 obsoletes RFC 7232. [Historical source](${url})`;

    test.prepareFinalCandidateReview.resolves({ ...context, continuationAllowed: false, evidence: [
        { sourceRef: 'historical', url, observedKind: 'extracted_page', content: 'RFC 9110 obsoletes RFC 7231.' },
      ] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'final', answer: 'RFC 9110 obsoletes RFC 7231.', citations: [{ sourceRef: 'historical' }] })));

    test.review.onSecondCall().callsFake(audited('RFC 9110 obsoletes RFC 7231.', 'historical', 'RFC 9110 obsoletes RFC 7231.'));

    const result = await drain(test);

    assert(result.message.content.some(item => item.type === 'text' && item.text.includes('RFC 7231')));
    sinon.assert.calledTwice(test.review);

    const payload = JSON.parse(test.review.firstCall.args[0].messages[0].content[0].text);

    assert.equal(payload.continuationAllowed, false);

    const grounding = test.review.secondCall.args[0] as LLMResponseOptions;
    const groundingPayload = JSON.parse(grounding.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''));

    assert(groundingPayload.draftSpans.some((span: { text: string }) => span.text.trim() === 'RFC 9110 obsoletes RFC 7231.'));
    assert.equal(grounding.beforeFinalCandidate, undefined);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['final']);
    assert(test.prepareCitationCorrection.args.every(args => args[4] !== true));
  });

  it('grounds an evidence-backed limitation without re-running the native continuation policy', async () => {
    const test = fixture('stream');
    const url = 'https://example.org/article';
    const passage = { sourceRef: 'article', url, content: 'The article describes the study; the shown passage has no publication date.', observedKind: 'extracted_page' };

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [passage] });

    test.review.onFirstCall().resolves(message(JSON.stringify({ kind: 'limitation', answer: 'The original publication date is unverified.', citations: [{ sourceRef: 'article' }] })));

    test.review.onSecondCall().callsFake(audited('The original publication date is unverified.', 'article', passage.content, 'limitation'));

    const result = await drain(test);

    const selected = auditPayload(test.review.secondCall.args[0]).draftSpans.find(span => span.text.trim() === 'The original publication date is unverified.');

    assert(selected);
    assert(result.message.content.some(item => item.type === 'text' && item.text === `${selected.text}\n\n[example.org](<${url}>)`));
    sinon.assert.calledTwice(test.review);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['final']);

    const grounding = test.review.secondCall.args[0] as LLMResponseOptions;

    assert.equal(grounding.beforeFinalCandidate, undefined);
    assert.deepEqual(grounding.tools, []);

    const payload = auditPayload(grounding);

    assert(payload.draftSpans.some((span: { text: string }) => span.text.trim() === 'The original publication date is unverified.'));
    assert(payload.evidenceSpans.some(span => span.sourceRef === passage.sourceRef));
  });

  for (const remaining of [0, 1]) it(`keeps a grounding continuation inside the existing native allowance of ${remaining}`, async () => {
    const test = fixture('stream');
    const url = 'https://example.org/article';

    test.remainingTurns.value = remaining;

    test.prepareFinalCandidateReview.resolves({ ...context, evidence: [
        { sourceRef: 'article', url, content: 'The shown article passage does not include its publication date.', observedKind: 'extracted_page' },
      ], sources: [{ sourceRef: 'article', observedKind: 'extracted_page', links: [] }] });

    const final = message(JSON.stringify({ kind: 'limitation', answer: 'The original publication date is unverified.', citations: [{ sourceRef: 'article' }] }));

    test.review.resolves(final);

    test.review.onCall(1).resolves(message(JSON.stringify({ kind: 'continue', plan: { kind: 'open', sourceRef: 'article', startLine: 1, lineCount: 40 } })));

    test.review.onCall(3).callsFake(audited('The original publication date is unverified.', 'article',
      'The shown article passage does not include its publication date.', 'limitation'));

    if (!remaining) {
      await assert.rejects(drain(test), { code: 'web_citation_unverified' });
      sinon.assert.calledTwice(test.review);
      assert.deepEqual(test.decisions, []);

      return;
    }

    await drain(test);

    assert.equal(test.review.callCount, 4);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final']);
    assert((test.decisions[0] as { instruction: string }).instruction.includes('"tool":"web_open"'));

    const payloads = test.review.args.map(([options]) => JSON.parse((options as LLMResponseOptions).messages[0].content
      .flatMap(item => item.type === 'text' ? [item.text] : []).join('')));

    assert.deepEqual(payloads.map(payload => payload.continuationAllowed), [true, true, false, false]);
    assert.equal('draftSpans' in payloads[0], false);
    assert.equal('draftSpans' in payloads[1], true);
    assert.equal('draftSpans' in payloads[2], false);
    assert.equal('draftSpans' in payloads[3], true);
    assert(payloads.every(payload => !Object.hasOwn(payload, 'revisionGuidance')));
    assert.deepEqual(Object.keys(test.decisions[0] as object).sort(), ['instruction', 'kind']);
    assert(test.prepareCitationCorrection.args.every(args => args[4] !== true));
  });

  it('rejects retrieval continuation from historical-only source review', async () => {
    const test = fixture('stream');

    test.prepareFinalCandidateReview.resolves({ ...context, continuationAllowed: false });

    test.review.resolves(message(JSON.stringify({ kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'new terms' } })));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledOnce(test.review);
    assert.equal(test.decisions.length, 0);
  });

  it('continues through another missing-evidence step within the existing native allowance', async () => {
    const test = fixture('stream');

    test.review.onCall(0).resolves(message(JSON.stringify({ kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'new content terms' } })));

    test.review.onCall(1).resolves(message(JSON.stringify({ kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'further content terms' } })));

    await drain(test);

    assert.equal(test.review.callCount, 3);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'continue', 'final']);
  });

  it('rejects another continuation after the shared native allowance is exhausted', async () => {
    const test = fixture('stream');

    test.remainingTurns.value = 1;

    test.review.resolves(message(JSON.stringify({ kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'new content terms' } })));

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.calledTwice(test.review);
    assert.equal(test.decisions.length, 1);
  });

  for (const restriction of ['counter', 'tools'] as const) it(`rejects continuation when the ${restriction} forbids further tools`, async () => {
    const test = fixture('response');

    if (restriction === 'counter') test.remainingTurns.value = 0;

    test.review.resolves(message(JSON.stringify({ kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'new terms' } })));

    await assert.rejects(drain(test, restriction === 'tools' ? { ...request, tools: [{ name: 'web_find' }] } : request), { code: 'web_citation_unverified' });
    sinon.assert.calledOnce(test.review);
  });

  for (const stage of ['prepare', 'review', 'recheck'] as const) it(`does not publish a completion cancelled during ${stage}`, async () => {
    const test = fixture('stream');
    const controller = new AbortController();

    if (stage === 'prepare') test.prepareFinalCandidateReview.callsFake(async () => {
      controller.abort();

      return context;
    });

    if (stage === 'review') test.review.callsFake(async () => {
      controller.abort();

      return message(JSON.stringify({ kind: 'limitation', answer: 'No evidence.', citations: [] }));
    });

    if (stage === 'recheck') test.prepareCitationCorrection.callsFake(async () => {
      controller.abort();

      return undefined;
    });

    await assert.rejects(drain(test, { ...request, abortSignal: controller.signal }));
    assert.equal(test.review.callCount, stage === 'prepare' ? 0 : 1);
  });

  it('does not review after the immutable observation authority becomes unavailable', async () => {
    const test = fixture('response');

    test.prepareFinalCandidateReview.rejects(new WebRetrievalError('web_authority_unavailable'));

    await assert.rejects(drain(test), { code: 'web_authority_unavailable' });
    sinon.assert.notCalled(test.review);
  });

  for (const kind of ['limitation', 'continue'] as const) it(`rechecks SQL authority after a paid ${kind} decision without relying on the abort signal`, async () => {
    const test = fixture('stream');

    test.prepareFinalCandidateReview.onSecondCall().resolves(undefined);

    if (kind === 'continue') test.review.resolves(message(JSON.stringify({ kind, plan: { kind: 'search', basedOnInvocationId: 'search', query: 'new terms' } })));

    await assert.rejects(drain(test), { code: 'web_authority_unavailable' });
    sinon.assert.calledOnce(test.review);
    assert.equal(test.decisions.length, 0);
  });

  it('fails if a provider advertises the policy but completes a different candidate', async () => {
    const test = fixture('response');

    test.provider.getResponse = async () => message('Ignored policy and unsupported answer.');

    await assert.rejects(drain(test), { code: 'web_citation_unverified' });
    sinon.assert.notCalled(test.review);
  });

  it('uses each active execution allowance rather than persisting hidden Run counters', async () => {
    const test = fixture('response');
    const plan = message(JSON.stringify({ kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'new terms' } }));

    test.review.onCall(0).resolves(plan);

    test.review.onCall(2).resolves(plan);
    await drain(test);
    await drain(test);

    assert.equal(test.review.callCount, 4);
    assert.deepEqual(test.decisions.map(item => (item as { kind: string }).kind), ['continue', 'final', 'continue', 'final']);
  });
});
