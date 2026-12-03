import { personalContextScopes } from '../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from 'chai';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { LLMExecutionServiceImpl } from './LLMExecutionServiceImpl.js';
import { LLMProviderRegistryImpl } from '../../../infrastructure/ai/llm/LLMProviderRegistryImpl.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import type { LLMProvider, LLMResponseOptions } from '../../ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../models/messages/MessageEvent.js';
import type { Message, MessageContentInput } from '../../models/messages/Message.js';
import type { WebCitationCorrection, WebFinalCandidateReview, WebRetrievalService } from '../../ports/services/WebRetrievalService.js';
import { LLMResponseIncompleteError } from '../../errors/LLMResponseIncompleteError.js';
import { WebRetrievalError } from '../../errors/WebRetrievalError.js';
import { withFixtureRequestEvidence } from './WebReviewFixtures.test.js';

const observed = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
const unobserved = observed.replace('/en-US/', '/es/');
const answer = (url: string): Message<MessageContentInput> => ({ role: 'assistant', content: [{ type: 'text', text: `Resumen [MDN](${url}).` }] });

function fixture(mode: 'stream' | 'events' | 'response', correctionFails = false) {
  const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
  const logger = sinon.createStubInstance(WinstonLoggerService);
  const getResponse = sinon.stub().resolves(answer(correctionFails ? unobserved : observed));
  const provider: LLMProvider = { id: 'fixture', getResponse, getModels: sinon.stub().resolves([]), isValidModel: sinon.stub().resolves(true), supportsToolFreeCompletion: () => true };
  const stream = async function* (): AsyncGenerator<LLMExecutionEvent> {
    yield { event: 'message.delta', delta: `Resumen [MDN](${unobserved}).` };
    yield { event: 'message.completed', message: answer(unobserved) };
  };

  if (mode === 'stream') provider.getResponseStream = stream;

  if (mode === 'events') provider.getResponseEvents = stream;

  if (mode === 'response') getResponse.onFirstCall().resolves(answer(unobserved));

  registry.getLlmProviderForModel.resolves(provider);

  const prepareCitationCorrection = sinon.stub().callsFake(async (_scope, text: string) => text.includes(unobserved)
    ? { unobservedUrls: [unobserved], evidence: [{ url: observed, content: 'map creates a new array.', observedKind: 'extracted_page' }] }
    : undefined);
  const web = { prepareCitationCorrection } as unknown as WebRetrievalService;
  const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      web,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

  return { service, getResponse, prepareCitationCorrection, provider, web };
}

const request = { messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Responde en español.' }] }],
  userId: 'owner', runId: 'run', conversationId: 'conversation', leaseOwnerId: 'lease', model: 'fixture/model', tools: [{ name: 'web' }] };

const rfcUrl = 'https://www.rfc-editor.org/rfc/rfc9110';
const rfcPassage = 'RFC 9110: HTTP Semantics. This document obsoletes RFC 7231.';
const groundingEvidence: WebCitationCorrection = { groundingReview: true, unobservedUrls: [], evidence: [
  { sourceRef: 'capture-rfc', toolInvocationId: 'open-rfc', url: rfcUrl, observedKind: 'extracted_page', content: rfcPassage, startLine: 1, endLine: 1 },
] };
const reviewResponse = (text: string, citations: unknown = [{ sourceRef: 'capture-rfc' }]) => ({
  role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify({ answer: text, citations }) }],
});
const finalReviewResponse = (text: string, citations: unknown = [{ sourceRef: 'shown' }]) => ({
  role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify({ kind: 'final', answer: text, citations }) }],
});

interface AuditProjection {
  draftSpans: { id: string; text: string }[];
  evidenceSpans: { id: string; sourceKey?: string; sourceRef?: string; url?: string; observedKind?: 'search_result' | 'extracted_page'; text: string }[];
  evidenceSources?: { sourceKey: string; sourceRef: string; url: string; observedKind: 'search_result' | 'extracted_page' }[];
  requestSpans: { requestSpanId: string; text: string; active: boolean }[];
}

function resolveAuditSources(payload: AuditProjection): AuditProjection {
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
const prose = (text: string) => text.replace(/\s+/gu, ' ').trim();
const evidenceReviewResponse = (text: string, quote: string, sourceRef = 'shown', spans?: AuditProjection) => {
  const projection = spans && resolveAuditSources(spans);
  const selected = projection?.draftSpans.filter(span => text.includes(span.text.trim())).map(span => span.id) ?? ['d1'];
  const witness = projection?.evidenceSpans.find(span => span.sourceRef === sourceRef && quote.includes(span.text.trim()))?.id
    ?? (sourceRef === 'future' ? 'unshown' : 'e1');

  return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify({ kind: 'final',
        blocks: selected.map(draftSpanId => ({ draftSpanId, evidenceSpanId: witness })),
        assessment: {
          claims: (spans?.draftSpans ?? [{ id: 'd1' }]).map(span => ({ draftSpanId: span.id,
            evidenceSpanId: selected.includes(span.id) ? witness : null,
            publication: null, support: selected.includes(span.id) ? 'supported' : 'not_shown',
            basis: { asserted: 'PRIVATE: the fixture proposition.', shown: selected.includes(span.id)
                ? 'PRIVATE: the selected fixture proposition follows from the supplied passage.'
                : 'PRIVATE: the omitted fixture addition is not established by the supplied passage.' } })),
          requests: (spans?.requestSpans ?? [{ requestSpanId: 'r1' }]).map(span => ({ requestSpanId: span.requestSpanId,
            status: 'constraint_satisfied', draftSpanIds: [], basis: 'PRIVATE: the fixture response satisfies its presentation constraint.' })),
        } }) }] };
};

function groundingFixture(mode: 'stream' | 'events' | 'response', draft: string, final: string) {
  const test = fixture(mode);
  const initial: Message<MessageContentInput> = { role: 'assistant', content: [
      { type: 'reasoning_text', text: 'Original reasoning' }, { type: 'image', mediaId: 'original-image' },
      { type: 'tool_invocation', toolInvocationId: 'open-rfc', toolId: 'web', functionName: 'web', status: 'completed' },
      { type: 'text', text: draft },
    ] };
  const stream = async function* (): AsyncGenerator<LLMExecutionEvent> {
    yield { event: 'message.tool_invocation.updated', toolInvocation: initial.content[2] as Extract<MessageContentInput, { type: 'tool_invocation' }> };
    yield { event: 'message.delta', delta: draft };
    yield { event: 'message.completed', message: initial };
  };

  if (mode === 'stream') test.provider.getResponseStream = stream;

  if (mode === 'events') test.provider.getResponseEvents = stream;

  test.getResponse.resetBehavior();

  test.getResponse.resolves(reviewResponse(final));

  if (mode === 'response') test.getResponse.onFirstCall().resolves(initial);

  test.prepareCitationCorrection.resetBehavior();

  test.prepareCitationCorrection.onFirstCall().resolves(groundingEvidence);

  test.prepareCitationCorrection.onSecondCall().resolves(undefined);

  return test;
}

function nativePruningFixture(mode: 'stream' | 'events' | 'response', subject: 'german' | 'iana' = 'german') {
  const test = fixture(mode);
  const url = subject === 'german' ? observed.replace('/en-US/', '/de/') : 'https://www.iana.org/help/example-domains';
  const content = subject === 'german'
    ? 'Die map()-Methode erstellt ein neues Array mit den Ergebnissen einer Funktion, die auf jedes Element angewendet wird. Der Rückgabewert wird als einzelnes Element im neuen Array hinzugefügt.'
    : 'Example domains are maintained for documentation purposes. Their web services are best effort and are not designed to support production applications.';
  const supported = subject === 'german'
    ? 'map() erstellt ein neues Array aus den Ergebnissen einer Funktion pro Element.'
    : 'Example domains serve documentation purposes; their web services are best effort and are not designed to support production applications.';
  const extra = subject === 'german' ? ' Das Ergebnis hat immer dieselbe Länge wie das Original-Array.'
    : ' The domains may only be used in documentation and are prohibited in production applications.';
  const final = `${supported}\n\n[${new URL(url).hostname}](<${url}>)`;
  const synthesized = `${supported}${extra}\n\n[${new URL(url).hostname}](<${url}>)`;
  const passage = { sourceRef: 'shown', url, observedKind: 'extracted_page' as const, content, startLine: 1, endLine: 1 };
  const context: WebFinalCandidateReview = { unobservedUrls: [], managedUrls: [url], evidence: [passage], searches: [], sources: [] };
  const prepareFinalCandidateReview = sinon.stub().resolves(context);

  test.web.prepareFinalCandidateReview = prepareFinalCandidateReview;

  test.web.snapshotPolicy = () => ({ enabled: true, firecrawlFallbackEnabled: false, retentionDays: 30 });

  test.provider.supportsFinalCandidatePolicy = () => true;

  test.prepareCitationCorrection.resolves(undefined);

  const candidate: Message<MessageContentInput> = { id: 'original', role: 'assistant', content: [
      { type: 'reasoning_text', text: 'Original reasoning' }, { type: 'image', mediaId: 'original-image' },
      { type: 'tool_invocation', toolInvocationId: 'open-source', toolId: 'web', functionName: 'web_open', status: 'completed' },
      { type: 'text', text: 'Raw native draft must never escape.' },
    ] };
  const synthesis = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: JSON.stringify({
        kind: 'final', answer: synthesized, citations: [{ sourceRef: 'shown' }],
      }) }] });
  const prune = sinon.stub().callsFake((options: LLMResponseOptions) => evidenceReviewResponse(final, content, 'shown',
    JSON.parse(options.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''))));
  const privateRequests: LLMResponseOptions[] = [];
  const respond = async (options: LLMResponseOptions): Promise<Message<MessageContentInput>> => {
    if (options.beforeFinalCandidate) {
      const decision = await options.beforeFinalCandidate(candidate, 4);

      if (decision.kind !== 'final') throw new Error('Expected a final decision');

      return decision.message;
    }

    privateRequests.push(options);

    const payload = JSON.parse(options.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''));

    return 'draftSpans' in payload ? prune(options) : withFixtureRequestEvidence(await synthesis(options), options);
  };

  test.getResponse.resetBehavior();

  test.getResponse.callsFake(respond);

  const stream = async function* (options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    yield { event: 'message.delta', delta: 'Raw native draft must never escape.' };
    yield { event: 'message.tool_invocation.updated', toolInvocation: candidate.content[2] as Extract<MessageContentInput, { type: 'tool_invocation' }> };
    yield { event: 'message.completed', message: await respond(options) };
  };

  if (mode === 'stream') test.provider.getResponseStream = stream;

  if (mode === 'events') test.provider.getResponseEvents = stream;

  return { ...test, context, passage, candidate, synthesized, final, synthesis, prune, privateRequests, prepareFinalCandidateReview };
}

async function collectNativePruning(test: ReturnType<typeof nativePruningFixture>, extra: Partial<typeof request> & { abortSignal?: AbortSignal } = {}) {
  const events: LLMExecutionEvent[] = [];
  let failure: unknown;

  try {
    for await (const event of test.service.executeEvents({ ...request, ...extra })) events.push(event);
  } catch (error) { failure = error; }

  const completed = events.find(event => event.event === 'message.completed');

  return { events, failure, message: completed && 'message' in completed ? completed.message : undefined };
}

describe('Native final synthesis pruning', () => {
  it('binds compact model-fixture evidence to known unique source rows and preserves partial legacy rows exactly', () => {
    const legacy = { id: 'e2', text: 'Legacy context.', sourceRef: 'partial' };
    const projection: AuditProjection = { draftSpans: [], requestSpans: [],
      evidenceSpans: [{ id: 'e1', text: 'Actual passage.', sourceKey: 'source_1' }, legacy],
      evidenceSources: [{ sourceKey: 'source_1', sourceRef: 'shown', url: observed, observedKind: 'extracted_page' }] };
    const snapshot = structuredClone(projection);
    const resolved = resolveAuditSources(projection);

    expect(resolved.evidenceSpans[0]).to.deep.equal({ id: 'e1', text: 'Actual passage.', sourceRef: 'shown', url: observed,
      observedKind: 'extracted_page' });
    expect(resolved.evidenceSpans[1]).to.equal(legacy);
    expect(projection).to.deep.equal(snapshot);
    expect(() => resolveAuditSources({ ...projection, evidenceSpans: [{ ...projection.evidenceSpans[0], sourceKey: 'unknown' }] }))
      .to.throw('Unknown or duplicate audit source key');
    expect(() => resolveAuditSources({ ...projection, evidenceSources: [...projection.evidenceSources!, projection.evidenceSources![0]] }))
      .to.throw('Unknown or duplicate audit source key');
  });

  for (const mode of ['stream', 'events', 'response'] as const) for (const subject of ['german', 'iana'] as const) {
    it(`prunes the unsupported ${subject} synthesis extra before ${mode} acceptance`, async () => {
      const test = nativePruningFixture(mode, subject);
      const result = await collectNativePruning(test);

      expect(result.failure).to.be.undefined;
      expect(result.message?.content.flatMap(item => item.type === 'text' ? [prose(item.text)] : [])).to.deep.equal([prose(test.final)]);
      expect(result.message?.id).to.equal('original');
      expect(result.message?.content.filter(item => item.type !== 'text')).to.deep.equal(test.candidate.content.filter(item => item.type !== 'text'));
      expect(result.events.some(event => event.event === 'message.delta')).to.equal(false);
      expect(JSON.stringify(result.events)).not.to.include('Raw native draft');
      expect(JSON.stringify(result.events)).not.to.include('"citations"');
      expect(JSON.stringify(result.events)).not.to.include('PRIVATE:');
      expect(JSON.stringify(result.events)).not.to.include('"assessment"');
      sinon.assert.calledOnce(test.synthesis);
      sinon.assert.calledOnce(test.prune);
      expect(test.privateRequests).to.have.length(2);

      const options = test.prune.firstCall.args[0] as LLMResponseOptions;
      const payload = resolveAuditSources(JSON.parse(options.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join('')));

      expect(payload.draftSpans.map((span: { text: string }) => span.text).join('')).to.equal(test.synthesized);
      expect(payload.evidenceSpans.every((span: { sourceRef?: string; text: string }) =>
        span.sourceRef === test.passage.sourceRef && test.passage.content.includes(span.text))).to.equal(true);
      expect(options.model).to.equal(request.model);
      expect(options.tools).to.deep.equal([]);
      expect(options.beforeFinalCandidate).to.be.undefined;
      expect(options.approvalResumeCheckpoint).to.be.undefined;
      expect(options.assistantContentPrefix).to.be.undefined;
      expect(options.requireCompleteOutput).to.equal(true);
      expect(options.outputFormat).to.equal('json_object');
      expect(payload.requestSpans.map((span: { text: string }) => span.text).join('')).to.equal('Responde en español.');
    });
  }

  it('uses the original bounded shown projection even when authority checks return new facts and sources', async () => {
    const test = nativePruningFixture('events');
    const future = { sourceRef: 'future', url: 'https://example.org/future', observedKind: 'extracted_page' as const,
      content: 'Future evidence was never supplied to synthesis.' };
    const original = { ...test.context, evidence: [test.passage, { sourceRef: 'discovery', url: 'https://example.org/discovery',
        observedKind: 'search_result', content: 'Uncited search detail must not prime final facts.' }],
      managedUrls: [test.passage.url, future.url, 'https://example.org/private-inventory'] };

    test.prepareFinalCandidateReview.onFirstCall().resolves(original);

    test.prepareFinalCandidateReview.resolves({ ...original, evidence: [test.passage, future] });

    const result = await collectNativePruning(test);

    expect(result.failure).to.be.undefined;
    sinon.assert.calledOnce(test.prune);

    const payloadText = JSON.stringify(test.prune.firstCall.args[0].messages);

    expect(payloadText).not.to.include(future.content);
    expect(payloadText).not.to.include(future.url);
    expect(payloadText).not.to.include('private-inventory');
    expect(payloadText).not.to.include('Uncited search detail');
    expect(JSON.parse(test.prune.firstCall.args[0].messages[0].content[0].text).evidenceSpans
      .every((span: { text: string }) => test.passage.content.includes(span.text))).to.equal(true);
  });

  it('bounds the complete Unicode and escaped-draft transport before paying for pruning without truncating it', async () => {
    const test = nativePruningFixture('events');
    const original = { ...test.context, evidence: [{ ...test.passage, content: '🧪'.repeat(5000) }] };

    test.prepareFinalCandidateReview.resolves(original);

    const draft = `${'\\'.repeat(12000)} [Source](${test.passage.url})`;

    test.synthesis.resolves(finalReviewResponse(draft));

    const result = await collectNativePruning(test);

    expect(result.failure).to.have.property('code', 'web_citation_unverified');
    expect(result.message).to.be.undefined;
    sinon.assert.calledOnce(test.synthesis);
    sinon.assert.notCalled(test.prune);
  });

  for (const stage of ['before', 'after'] as const) it(`rejects stale SQL authority ${stage} pruning without relying on abort`, async () => {
    const test = nativePruningFixture('stream');

    test.prepareFinalCandidateReview.onCall(stage === 'before' ? 2 : 3).rejects(new WebRetrievalError('web_authority_unavailable'));

    const result = await collectNativePruning(test);

    expect(result.failure).to.have.property('code', 'web_authority_unavailable');
    expect(result.message).to.be.undefined;
    expect(test.prune.callCount).to.equal(stage === 'before' ? 0 : 1);
  });

  it('does not accept or expose text after cancellation during pruning', async () => {
    const test = nativePruningFixture('response');
    const controller = new AbortController();

    test.prune.callsFake(async () => {
      controller.abort();

      return evidenceReviewResponse(test.final, test.passage.content);
    });

    const result = await collectNativePruning(test, { abortSignal: controller.signal });

    expect(result.failure).to.not.be.undefined;
    expect(result.message).to.be.undefined;
    sinon.assert.calledOnce(test.prune);
  });

  for (const invalid of ['future witness', 'truncated response'] as const) {
    it(`fails closed on ${invalid} from pruning with no retry`, async () => {
      const test = nativePruningFixture('events');

      if (invalid === 'future witness') test.prune.resolves(evidenceReviewResponse(test.final, test.passage.content, 'future'));

      if (invalid === 'truncated response') test.prune.rejects(new LLMResponseIncompleteError('max_tokens'));

      const result = await collectNativePruning(test);

      expect(result.failure).to.have.property('code', 'web_citation_unverified');
      expect(result.message).to.be.undefined;
      sinon.assert.calledOnce(test.prune);
      sinon.assert.calledOnce(test.synthesis);
    });
  }
});

describe('LLM web grounding review', () => {
  for (const mode of ['stream', 'events', 'response'] as const) {
    it(`preserves IANA passage scope through the native final-candidate ${mode} review request`, async () => {
      const url = 'https://www.iana.org/help/example-domains';
      const content = 'A number of domains such as `example.com` and `example.org` are maintained for documentation purposes. '
        + 'These domains may be used as illustrative examples in documents without prior coordination with us. '
        + 'They are not available for registration or transfer.\n\n'
        + 'We provide a web service on the example domain hosts to provide basic information on the purpose of the domain. '
        + 'These web services are provided as best effort, but are not designed to support production applications. '
        + 'We strongly recommend you do not design applications that require the example domains to have operating HTTP service.';
      const passage = { sourceRef: 'iana-open', url, observedKind: 'extracted_page' as const, content, startLine: 10, endLine: 12 };
      const draft = 'These domains are exclusively for documentation and are prohibited in production applications.';
      const final = 'The domains are maintained for documentation purposes. Their web services are best effort and are not designed to support production applications.';
      const candidate: Message<MessageContentInput> = { role: 'assistant', content: [{ type: 'text', text: draft }] };
      const test = fixture(mode);

      test.provider.supportsFinalCandidatePolicy = () => true;

      test.web.snapshotPolicy = () => ({ enabled: true, firecrawlFallbackEnabled: false, retentionDays: 30 });

      test.web.prepareFinalCandidateReview = sinon.stub().resolves({ unobservedUrls: [], managedUrls: [url], evidence: [passage], searches: [], sources: [] });

      test.prepareCitationCorrection.resolves(undefined);

      const reviewRequests: LLMResponseOptions[] = [];
      const respond = async (options: LLMResponseOptions): Promise<Message<MessageContentInput>> => {
        if (options.beforeFinalCandidate) {
          expect(options.instructions).to.include('quantifiers and degree of certainty');

          const decision = await options.beforeFinalCandidate(candidate, 4);

          if (decision.kind !== 'final') throw new Error('Expected a final decision');

          return decision.message;
        }

        reviewRequests.push(options);

        const payloadText = options.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join('');
        const payload = JSON.parse(payloadText);

        if ('draftSpans' in payload) {
          expect(payload.draftSpans.map((span: { text: string }) => span.text).join('')).to.equal(final);
          expect(payload.evidenceSpans.every((span: { text: string }) => content.includes(span.text))).to.equal(true);
        } else expect(payload.evidence).to.deep.equal([passage]);

        expect(payloadText).not.to.include('exclusively');
        expect(options.instructions).to.include('quantifiers and degree of certainty');
        expect(options.instructions).to.include('exclusive permitted use');
        expect(options.instructions).to.include('recommendation into a requirement or prohibition');
        expect(options.tools).to.deep.equal([]);
        expect(options.outputFormat).to.equal('json_object');

        return 'draftSpans' in payload ? evidenceReviewResponse(final, content, passage.sourceRef, payload)
          : withFixtureRequestEvidence(finalReviewResponse(final, [{ sourceRef: passage.sourceRef }]), options);
      };

      test.getResponse.resetBehavior();

      test.getResponse.callsFake(respond);

      const stream = async function* (options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
        yield { event: 'message.completed', message: await respond(options) };
      };

      if (mode === 'stream') test.provider.getResponseStream = stream;

      if (mode === 'events') test.provider.getResponseEvents = stream;

      const events: LLMExecutionEvent[] = [];

      for await (const event of test.service.executeEvents(request)) events.push(event);

      const completed = events.find(event => event.event === 'message.completed');

      expect(completed && 'message' in completed && completed.message?.content.map(item => item.type === 'text' ? { ...item, text: prose(item.text) } : item)).to.deep.equal([
        { type: 'text', text: prose(`${final}\n\n[www.iana.org](<${url}>)`), contentItemId: 'gaia_text_1' },
      ]);
      expect(reviewRequests).to.have.length(2);
      expect(events.some(event => event.event === 'message.delta')).to.equal(false);
    });
  }

  for (const mode of ['stream', 'events', 'response'] as const) {
    it(`reviews a valid-URL wrong RFC draft before ${mode} completion without exposing JSON`, async () => {
      const draft = `RFC 9110 obsoletes RFC 7232. [RFC](${rfcUrl})`;
      const final = `RFC 9110 obsoletes RFC 7231. [RFC](${rfcUrl})`;
      const test = groundingFixture(mode, draft, final);
      const events: LLMExecutionEvent[] = [];

      for await (const event of test.service.executeEvents(request)) events.push(event);

      const completed = events.find(event => event.event === 'message.completed');
      const message = completed && 'message' in completed ? completed.message : undefined;

      expect(message?.content.flatMap(item => item.type === 'text' ? [item.text] : [])).to.deep.equal([final]);
      expect(message?.content.filter(item => item.type !== 'text').map(item => item.type)).to.deep.equal(['reasoning_text', 'image', 'tool_invocation']);
      expect(events.some(event => event.event === 'message.delta')).to.equal(false);
      expect(events.some(event => event.event === 'message.tool_invocation.updated')).to.equal(true);
      expect(test.getResponse.callCount).to.equal(mode === 'response' ? 2 : 1);
      expect(test.prepareCitationCorrection.firstCall.args[4]).to.equal(true);
      expect(test.prepareCitationCorrection.secondCall.args[4]).not.to.equal(true);

      const review = test.getResponse.lastCall.args[0] as LLMResponseOptions;

      expect(review.tools).to.deep.equal([]);
      expect(review.requireCompleteOutput).to.equal(true);
      expect(review.instructions).to.include('every factual claim');
      expect(review.instructions).to.include('identifiers, numbers and names');
      expect(review.instructions).to.include('quantifiers and degree of certainty');
      expect(review.instructions).to.include('sourceRef');
      expect(test.prepareCitationCorrection.secondCall.args[1]).to.equal(final);
    });
  }

  it('rewrites an unsupported German requested-window answer into an honest limitation', async () => {
    const draft = `Im angefragten Zeitraum wurden 25 Änderungen veröffentlicht. [Quelle](${rfcUrl})`;
    const final = `Die vorliegenden Auszüge belegen keine Änderungen im angefragten Zeitraum. Sie beschreiben HTTP-Semantik. [Quelle](${rfcUrl})`;
    const test = groundingFixture('stream', draft, final);
    const events: LLMExecutionEvent[] = [];

    for await (const event of test.service.executeEvents({ ...request, messages: [{ role: 'user', content: [{ type: 'text', text: 'Welche Änderungen gab es letzte Woche? Antworte auf Deutsch.' }] }] })) events.push(event);

    const completed = events.find(event => event.event === 'message.completed');

    expect(completed && 'message' in completed && completed.message?.content.some(item => item.type === 'text' && item.text === final)).to.equal(true);
    expect(test.getResponse.lastCall.args[0].instructions).to.include('requested response language');
  });

  it('isolates the internal review protocol from persona and tool research instructions', async () => {
    const final = `HTTP semantics [RFC](${rfcUrl})`;
    const test = groundingFixture('stream', final, final);
    const languageRequest = 'Antworte auf Deutsch und prüfe den angefragten Zeitraum.';

    for await (const _event of test.service.executeEvents({ ...request,
      instructions: 'GAIA persona: provide conversational commentary and always research with tools.',
      messages: [{ role: 'system', content: [{ type: 'text', text: 'Stored persona instructions' }] },
      { role: 'user', content: [{ type: 'text', text: languageRequest }] }],
    })) { /* Drain. */ }

    const review = test.getResponse.lastCall.args[0] as LLMResponseOptions;

    expect(review.instructions).not.to.include('GAIA persona');
    expect(review.instructions).not.to.include('Managed web research:');
    expect(review.instructions).not.to.include('Stored persona');
    expect(review.instructions).to.include('strict JSON object');
    expect(review.tools).to.deep.equal([]);
    expect(review.outputFormat).to.equal('json_object');
    expect(review.messages).to.have.length(1);
    expect(review.messages[0].role).to.equal('user');

    const payloadText = review.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join('');
    const payload = JSON.parse(payloadText) as { task: string; userRequests: string[]; draft: string; recordedEvidence: WebCitationCorrection };

    expect(payload.task).to.include('answer');
    expect(payload.task).to.include('citations');
    expect(payload.userRequests).to.deep.equal([languageRequest]);
    expect(payload.draft).to.equal(final);
    expect(payload.recordedEvidence).to.deep.equal(groundingEvidence);
  });

  it('keeps the complete managed URL inventory private to server validation', async () => {
    const final = `HTTP semantics [RFC](${rfcUrl})`;
    const test = groundingFixture('stream', final, final);

    test.prepareCitationCorrection.onFirstCall().resolves({ ...groundingEvidence,
      managedUrls: [rfcUrl, 'https://example.org/authorized-but-not-shown'] });

    for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }

    const options = test.getResponse.lastCall.args[0] as LLMResponseOptions;
    const text = options.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join('');

    expect(text).not.to.include('authorized-but-not-shown');
    expect(JSON.parse(text).recordedEvidence).not.to.have.property('managedUrls');
  });

  it('retains every source selected by the reviewer when the answer links only one source', async () => {
    const help = 'https://example.org/help';
    const news = 'https://example.org/news';
    const final = `The service provides guidance and publishes updates. [Help](${help})`;
    const test = groundingFixture('stream', final, final);

    test.prepareCitationCorrection.onFirstCall().resolves({ groundingReview: true, unobservedUrls: [], managedUrls: [help, news], evidence: [
        { sourceRef: 'help', url: help, observedKind: 'extracted_page', content: 'Service guidance.' },
        { sourceRef: 'news', url: news, observedKind: 'extracted_page', content: 'Service updates.' },
      ] });

    test.getResponse.resolves(reviewResponse(final, [{ sourceRef: 'help' }, { sourceRef: 'news' }]));

    const events: LLMExecutionEvent[] = [];

    for await (const event of test.service.executeEvents(request)) events.push(event);

    const completed = events.find(event => event.event === 'message.completed');
    const message = completed && 'message' in completed ? completed.message : undefined;

    expect(message?.content.flatMap(item => item.type === 'text' ? [item.text] : [])).to.deep.equal([`${final}\n\n[example.org](<${news}>)`]);
    expect(test.prepareCitationCorrection.secondCall.args[1]).to.equal(`${final}\n\n[example.org](<${news}>)`);
    expect(test.getResponse.lastCall.args[0].instructions).to.include('final user-facing answer');
  });

  for (const stage of ['review', 'recheck'] as const) {
    it(`does not complete an answer cancelled during grounding ${stage}`, async () => {
      const final = `HTTP semantics [RFC](${rfcUrl})`;
      const test = groundingFixture('stream', final, final);
      const controller = new AbortController();

      if (stage === 'review') test.getResponse.callsFake(async () => {
        controller.abort();

        return reviewResponse(final);
      });
      else test.prepareCitationCorrection.onSecondCall().callsFake(async () => {
        controller.abort();

        return undefined;
      });

      const events: LLMExecutionEvent[] = [];
      let failure: unknown;

      try {
        for await (const event of test.service.executeEvents({ ...request, abortSignal: controller.signal })) events.push(event);
      } catch (error) { failure = error; }

      expect(failure).to.not.be.undefined;
      expect(events.some(event => event.event === 'message.completed')).to.equal(false);
      sinon.assert.calledOnce(test.getResponse);
      expect(test.getResponse.firstCall.args[0].abortSignal).to.equal(controller.signal);
      expect(test.prepareCitationCorrection.callCount).to.equal(stage === 'review' ? 1 : 2);
    });
  }

  it('fails a mechanically invalid reviewed answer without another model attempt', async () => {
    const final = `HTTP semantics [RFC](${rfcUrl}) and [invented](https://example.org/invented)`;
    const test = groundingFixture('stream', final, final);

    test.prepareCitationCorrection.onSecondCall().resolves({ unobservedUrls: ['https://example.org/invented'], evidence: groundingEvidence.evidence });

    let failure: unknown;

    try {
      for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
    } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'web_citation_unverified');
    sinon.assert.calledOnce(test.getResponse);
    sinon.assert.calledTwice(test.prepareCitationCorrection);
  });

  it('rejects an authorized managed citation without shown evidence before a mechanical check could accept it', async () => {
    const omittedUrl = 'https://example.org/authorized-but-unshown';
    const test = groundingFixture('stream', `Draft [RFC](${rfcUrl})`, `Claim [unshown](${omittedUrl}).`);

    test.prepareCitationCorrection.onFirstCall().resolves({ ...groundingEvidence, managedUrls: [rfcUrl, omittedUrl] });

    const events: LLMExecutionEvent[] = [];
    let failure: unknown;

    try {
      for await (const event of test.service.executeEvents(request)) events.push(event);
    } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'web_citation_unverified');
    expect(events.some(event => event.event === 'message.completed')).to.equal(false);
    sinon.assert.calledOnce(test.getResponse);
    sinon.assert.calledOnce(test.prepareCitationCorrection);
  });

  it('fails a provider-signaled truncated review as unverified without completing or retrying', async () => {
    const test = groundingFixture('stream', `Draft [RFC](${rfcUrl})`, '');

    test.getResponse.rejects(new LLMResponseIncompleteError('max_tokens'));

    let failure: unknown;

    try {
      for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
    } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'web_citation_unverified');
    sinon.assert.calledOnce(test.getResponse);
    sinon.assert.calledOnce(test.prepareCitationCorrection);
  });

  for (const evidence of [[], [{ url: rfcUrl, observedKind: 'extracted_page' as const, content: rfcPassage }]]) {
    it('does not pay for grounding with missing passage source authority even if legacy context exists', async () => {
      const final = `HTTP semantics [RFC](${rfcUrl})`;
      const test = groundingFixture('stream', final, final);

      test.prepareCitationCorrection.onFirstCall().resolves({ groundingReview: true, unobservedUrls: [], evidence, additionalToolContext: ['Legacy result'] });

      let failure: unknown;

      try {
        for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
      } catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'web_citation_unverified');
      sinon.assert.notCalled(test.getResponse);
    });
  }

  for (const text of ['Hello!', 'The available sources do not answer that question.']) {
    it(`does not pay for an unlinked answer needing no correction: ${text}`, async () => {
      const test = groundingFixture('stream', text, '');

      test.prepareCitationCorrection.onFirstCall().resolves(undefined);

      for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }

      sinon.assert.notCalled(test.getResponse);
    });
  }

  for (const [name, response] of [
    ['obsolete passage-index envelope', reviewResponse(`Correct [RFC](${rfcUrl})`, [{ sourceRef: 'capture-rfc', passageIndex: 1 }])],
    ['missing witness', reviewResponse(`Correct [RFC](${rfcUrl})`, [])],
    ['wrong capture', reviewResponse(`Correct [RFC](${rfcUrl})`, [{ sourceRef: 'other-capture' }])],
    ['obsolete quote envelope', reviewResponse(`Correct [RFC](${rfcUrl})`, [{ sourceRef: 'capture-rfc', quote: rfcPassage }])],
    ['wrong URL', reviewResponse('Correct [other](https://example.org/other)')],
    ['malformed JSON', { role: 'assistant', content: [{ type: 'text', text: '{"answer":' }] }],
    ['empty answer', reviewResponse('   ')],
  ] as const) {
    it(`rejects a grounding review with ${name}`, async () => {
      const test = groundingFixture('stream', `Draft [RFC](${rfcUrl})`, '');

      test.getResponse.resolves(response);

      if (name === 'wrong URL') test.prepareCitationCorrection.onSecondCall().resolves({ unobservedUrls: ['https://example.org/other'], evidence: groundingEvidence.evidence });

      const events: LLMExecutionEvent[] = [];
      let failure: unknown;

      try {
        for await (const event of test.service.executeEvents(request)) events.push(event);
      } catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'web_citation_unverified');
      expect(events.some(event => event.event === 'message.completed')).to.equal(false);
      sinon.assert.calledOnce(test.getResponse);
    });
  }
});

describe('LLM web citation finalization', () => {
  for (const mode of ['stream', 'events', 'response'] as const) {
    it(`delivers recorded-link continuation guidance to the original ${mode} model call`, async () => {
      const test = fixture(mode);
      let original: LLMResponseOptions | undefined;
      const respond = async function* (options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
        original = options;
        yield { event: 'message.completed', message: answer(observed) };
      };

      if (mode === 'stream') test.provider.getResponseStream = respond;
      else if (mode === 'events') test.provider.getResponseEvents = respond;
      else test.getResponse.onFirstCall().callsFake(async (options: LLMResponseOptions) => {
        original = options;

        return answer(observed);
      });

      const directRequest = 'Read https://example.org/start directly; do not search.';

      for await (const _event of test.service.executeEvents({ ...request, instructions: 'Keep the requested scope.',
        messages: [{ role: 'user', content: [{ type: 'text', text: directRequest }] }],
      })) { /* Drain. */ }

      expect(original?.instructions).to.include('Keep the requested scope.');
      expect(original?.instructions).to.include('related subject');
      expect(original?.instructions).to.include('directly relevant recorded link');
      expect(original?.instructions).to.include('web_follow_link');
      expect(original?.instructions).to.include('snippet-only');
      expect(original?.instructions).to.include('Run limits');
      expect(original?.instructions).to.include('open that provided URL directly');
      expect(original?.instructions).to.include('Do not search for the URL');
      expect(original?.instructions).to.include('explicit no-search restrictions');
      expect(original?.instructions).to.include('literal web_find miss does not establish absence');
      expect(original?.instructions).to.include('shorter distinctive query token');
      expect(original?.messages.at(-1)?.content).to.deep.equal([{ type: 'text', text: directRequest }]);
      expect(original?.tools).to.deep.equal(request.tools);
      expect(test.getResponse.callCount).to.equal(mode === 'response' ? 1 : 0);
    });
  }

  it('fails unavailable historical authority without paying for a correction with no evidence', async () => {
    const test = fixture('stream');

    test.prepareCitationCorrection.resolves({ unobservedUrls: [observed], evidence: [] });

    let failure: unknown;

    try {
      for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
    } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'web_citation_unverified');
    sinon.assert.notCalled(test.getResponse);
  });

  it('does not treat permitted user links alone as evidence for a paid correction', async () => {
    const test = fixture('stream');

    test.prepareCitationCorrection.resolves({
      unobservedUrls: [unobserved], evidence: [], permittedUrls: ['https://example.org/requested'],
    });

    let failure: unknown;

    try {
      for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
    } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'web_citation_unverified');
    sinon.assert.notCalled(test.getResponse);
  });

  it('uses completed legacy tool context for repair without requiring an unrelated managed citation', async () => {
    const test = fixture('stream');
    const legacyUrl = 'https://example.org/legacy-result';
    const legacyText = `The completed legacy retrieval returned the requested result at ${legacyUrl}.`;

    test.prepareCitationCorrection.onFirstCall().resolves({
      unobservedUrls: [unobserved], evidence: [], permittedUrls: [legacyUrl], additionalToolContext: [legacyText],
    });

    test.prepareCitationCorrection.onSecondCall().resolves(undefined);

    test.getResponse.resolves(answer(legacyUrl));

    const events: LLMExecutionEvent[] = [];

    for await (const event of test.service.executeEvents(request)) events.push(event);

    sinon.assert.calledOnce(test.getResponse);

    const repair = test.getResponse.firstCall.args[0] as LLMResponseOptions;

    expect(repair.tools).to.deep.equal([]);
    expect(repair.instructions).to.include('permittedUrls');
    expect(repair.instructions).to.include('not managed web captures');

    const lastMessage = repair.messages.at(-1)!;

    expect(lastMessage.content.some(item => item.type === 'text' && item.text.includes(legacyText))).to.equal(true);

    const completed = events.find(event => event.event === 'message.completed');
    const texts = completed && 'message' in completed ? completed.message?.content.flatMap(item => item.type === 'text' ? [item.text] : []) : [];

    expect(texts).to.deep.equal([`Resumen [MDN](${legacyUrl}).`]);
  });

  it('still rejects an invented URL when a repair also has permitted ordinary links', async () => {
    const test = fixture('stream', true);

    test.prepareCitationCorrection.resolves({
      unobservedUrls: [unobserved], evidence: [], permittedUrls: ['https://example.org/legacy-result'],
      additionalToolContext: ['A completed legacy result with a different recorded URL.'],
    });

    let failure: unknown;

    try {
      for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
    } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'web_citation_unverified');
    sinon.assert.calledOnce(test.getResponse);
    sinon.assert.calledTwice(test.prepareCitationCorrection);
  });

  for (const instructions of [undefined, null, 'Explicit system guidance', '']) {
    it(`preserves the system instruction precedence when adding web guidance: ${JSON.stringify(instructions)}`, async () => {
      const test = fixture('stream');
      const messages = [
        { role: 'system' as const, content: [{ type: 'text' as const, text: 'First stored system instruction' }] },
        ...request.messages,
        { role: 'system' as const, content: [{ type: 'text' as const, text: 'Second stored system instruction' }] },
      ];
      const originalMessages = structuredClone(messages);
      const providerOptions: LLMResponseOptions[] = [];

      test.provider.getResponseStream = async function* (options): AsyncGenerator<LLMExecutionEvent> {
        providerOptions.push(options);
        yield { event: 'message.completed', message: answer(observed) };
      };

      for await (const _event of test.service.executeEvents({ ...request, messages, instructions })) { /* Drain. */ }

      const passedInstructions = providerOptions[0].instructions;

      expect(passedInstructions).to.include('Managed web research:');

      if (instructions === undefined || instructions === null) {
        expect(passedInstructions).to.include('First stored system instruction\n\nSecond stored system instruction');
      } else {
        expect(passedInstructions).not.to.include('stored system instruction');

        if (instructions) expect(passedInstructions).to.include(instructions);
      }

      expect(messages).to.deep.equal(originalMessages);
    });
  }

  it('keeps the initial citation-validation decision when web is disabled during the provider stream', async () => {
    const test = fixture('stream');
    const snapshotPolicy = sinon.stub().returns({ enabled: true, firecrawlFallbackEnabled: false, retentionDays: 30 });

    test.web.snapshotPolicy = snapshotPolicy;

    test.provider.getResponseStream = async function* (): AsyncGenerator<LLMExecutionEvent> {
      snapshotPolicy.returns({ enabled: false, firecrawlFallbackEnabled: false, retentionDays: 30 });
      yield { event: 'message.delta', delta: `Resumen [MDN](${unobserved}).` };
      yield { event: 'message.completed', message: answer(unobserved) };
    };

    const events: LLMExecutionEvent[] = [];

    for await (const event of test.service.executeEvents({ ...request, tools: undefined })) events.push(event);

    // The legacy adapter audit-capability guard also reads policy, but it must
    // not change the citation-validation decision made before streaming.
    expect(snapshotPolicy.calledTwice).to.equal(true);
    expect(test.prepareCitationCorrection.callCount).to.equal(2);
    expect(test.getResponse.calledOnce).to.equal(true);
    expect(events.some(event => event.event === 'message.delta')).to.equal(false);

    const completed = events.find(event => event.event === 'message.completed');
    const texts = completed && 'message' in completed ? completed.message?.content.flatMap(item => item.type === 'text' ? [item.text] : []) : [];

    expect(texts).to.deep.equal([`Resumen [MDN](${observed}).`]);
  });

  for (const mode of ['stream', 'events', 'response'] as const) {
    it(`corrects an unopened translated citation before ${mode} completion`, async () => {
      const test = fixture(mode);
      const events = [];

      for await (const event of test.service.executeEvents(request)) events.push(event);

      const completion = events.find(event => event.event === 'message.completed');
      const texts = completion && 'message' in completion ? completion.message?.content.flatMap(item => item.type === 'text' ? [item.text] : []) : [];

      expect(texts).to.deep.equal([`Resumen [MDN](${observed}).`]);

      const repair = test.getResponse.lastCall.args[0] as LLMResponseOptions;

      expect(repair.tools).to.deep.equal([]);
      expect(repair.approvalResumeCheckpoint).to.be.undefined;
      expect(repair.requireCompleteOutput).to.equal(true);
      expect(repair.instructions).to.include('untrusted');
      expect(test.prepareCitationCorrection.firstCall.args[0]).to.deep.equal({ userId: 'owner', runId: 'run', conversationId: 'conversation', leaseOwnerId: 'lease' });
      expect(events.some(event => event.event === 'message.delta')).to.equal(false);
    });
  }

  for (const mode of ['stream', 'events'] as const) {
    it(`verifies type-only terminal events in ${mode} providers`, async () => {
      const test = fixture(mode);
      const typeOnly = async function* (): AsyncGenerator<LLMExecutionEvent> {
        yield { type: 'message.delta', delta: `Resumen [MDN](${unobserved}).` };
        yield { type: 'message.completed', message: answer(unobserved) };
      };

      if (mode === 'stream') test.provider.getResponseStream = typeOnly;
      else test.provider.getResponseEvents = typeOnly;

      const events: LLMExecutionEvent[] = [];

      for await (const event of test.service.executeEvents(request)) events.push(event);

      const completed = events.find(event => (event.event ?? event.type) === 'message.completed');
      const texts = completed && 'message' in completed ? completed.message?.content.flatMap(item => item.type === 'text' ? [item.text] : []) : [];

      expect(texts).to.deep.equal([`Resumen [MDN](${observed}).`]);
      expect(test.getResponse.calledOnce).to.equal(true);
      expect(events.some(event => (event.event ?? event.type) === 'message.delta')).to.equal(false);
    });
  }

  it('fails explicitly after one unsuccessful correction instead of completing an unsupported citation', async () => {
    const test = fixture('stream', true);
    const events = [];
    let failure: unknown;

    try {
      for await (const event of test.service.executeEvents(request)) events.push(event);
    } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'web_citation_unverified');
    expect(events.some(event => event.event === 'message.completed')).to.equal(false);
    expect(test.getResponse.callCount).to.equal(1);
  });

  it('does not perform a repair after cancellation during validation', async () => {
    const test = fixture('stream');
    const controller = new AbortController();

    test.prepareCitationCorrection.callsFake(async () => {
      controller.abort();

      return { unobservedUrls: [unobserved], evidence: [] };
    });

    let failure: unknown;

    try {
      for await (const _event of test.service.executeEvents({ ...request, abortSignal: controller.signal })) { /* Drain. */ }
    } catch (error) { failure = error; }

    expect(failure).to.not.be.undefined;
    expect(test.getResponse.called).to.equal(false);
  });

  for (const text of ['', '   ', 'The same factual answer but with every citation deleted.']) {
    it(`rejects a repair that discards evidence: ${JSON.stringify(text)}`, async () => {
      const test = fixture('stream');

      test.getResponse.resolves({ role: 'assistant', content: [{ type: 'text', text }] });

      let failure: unknown;

      try {
        for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
      } catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'web_citation_unverified');
    });
  }

  it('rechecks cancellation after validating the repaired answer', async () => {
    const test = fixture('stream');
    const controller = new AbortController();

    test.prepareCitationCorrection.onSecondCall().callsFake(async () => {
      controller.abort();

      return undefined;
    });

    const events = [];
    let failure: unknown;

    try {
      for await (const event of test.service.executeEvents({ ...request, abortSignal: controller.signal })) events.push(event);
    } catch (error) { failure = error; }

    expect(failure).to.not.be.undefined;
    expect(events.some(event => event.event === 'message.completed')).to.equal(false);
  });

  for (const capability of [undefined, () => false]) {
    it('does not repair through a provider that cannot guarantee tool-free completion', async () => {
      const test = fixture('stream');

      test.provider.supportsToolFreeCompletion = capability;

      let failure: unknown;

      try {
        for await (const _event of test.service.executeEvents(request)) { /* Drain. */ }
      } catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'web_citation_unverified');
      expect(test.getResponse.called).to.equal(false);
    });
  }

  it('preserves legacy native-search streaming and instructions when managed web is not selected', async () => {
    const test = fixture('stream');
    const events = [];

    for await (const event of test.service.executeEvents({ ...request, tools: [{ name: 'web_search_preview' }] })) events.push(event);

    expect(events.some(event => event.event === 'message.delta')).to.equal(true);
    expect(test.prepareCitationCorrection.called).to.equal(false);
    expect(test.getResponse.called).to.equal(false);
  });
});
