import { rejects } from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { WebCapture, WebRetrievalPolicy, WebSearchRequest } from "../../../domain/models/web/WebCapture.js";
import type { RunExecutionSnapshot } from "../../../domain/models/runs/RunExecutionSnapshot.js";
import type { ToolExecutionContext } from "../../../domain/models/tools/ToolExecutionContext.js";
import type { Message } from "../../../domain/models/messages/Message.js";
import type { ToolInvocationRepository } from "../../../domain/ports/repositories/tools/ToolInvocationRepository.js";
import { WebRetrievalProviderError } from "../../../domain/errors/WebRetrievalProviderError.js";
import { WebRetrievalService } from "./WebRetrievalService.js";
import { captureWindow } from "../../../domain/services/web/retrieval/WebCapturePolicy.js";
import { buildWebAnswerEvidence } from "../../../domain/services/web/evidence/WebAnswerEvidencePolicy.js";

describe("WebRetrievalService", () => {
  const scope = { userId: "user", conversationId: "conversation", runId: "run" };
  const context: ToolExecutionContext = {
    ...scope,
    leaseOwnerId: "worker-generation",
    conversation: { id: scope.conversationId },
    invocation: { providerToolCallId: "call", functionName: "web_search", toolInvocationId: "invocation" },
  };
  const capture: WebCapture = {
    id: "aaaa0000-0000-4000-8000-000000000000", scope, toolInvocationId: "invocation",
    provider: "tavily", kind: "extracted_page", url: "https://example.com/", title: "Source",
    observedAt: "2026-10-20T00:00:00.000Z", content: "First\nSecond\nThird",
    links: [{ id: "link_1", url: "https://example.com/next" }],
  };

  function fixture(overrides: Partial<WebRetrievalPolicy> = {}) {
    const config = sinon.createStubInstance(ConfigService);

    config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(true);
    config.getOptionalBoolean.withArgs("tools.web.firecrawlFallbackEnabled").returns(true);

    const policy: WebRetrievalPolicy = { enabled: true, firecrawlFallbackEnabled: true, retentionDays: 30, ...overrides };
    const snapshot: RunExecutionSnapshot = {
      runId: scope.runId, createdAt: new Date(), updatedAt: new Date(), input: {
        ...scope, triggerMessageId: "trigger", model: "fixture", instructions: "", trimmedMessageHistory: [], webRetrievalPolicy: policy,
      },
    };
    const snapshots = {
      save: sinon.stub().resolves(), getByRunId: sinon.stub().resolves(snapshot), deleteByRunId: sinon.stub().resolves(),
      listRecoverableRuns: sinon.stub().resolves([]), deleteTerminalSnapshotsOlderThan: sinon.stub().resolves(0),
    };
    const repository = {
      reserve: sinon.stub().resolves({ status: "reserved", claimVersion: 1 }),
      markDispatched: sinon.stub().resolves(2), accept: sinon.stub().resolves(true), fail: sinon.stub().resolves(true),
      getCapture: sinon.stub().resolves(capture), recordCaptureRead: sinon.stub().resolves(true), listRunCaptures: sinon.stub().resolves([]),
      hasAcceptedRetrieval: sinon.stub().resolves(false),
      getAcceptedSearchRequest: sinon.stub().resolves(null),
      listEvidenceObservations: sinon.stub().callsFake(async (_scope, ids: string[]) => ids.includes('invocation')
        ? [{ toolInvocationId: 'invocation', result: captureWindow(capture) }] : []),
      listConversationCaptures: sinon.stub().resolves([]), pruneExpired: sinon.stub().resolves(0),
    };
    const messages = {
      save: sinon.stub().resolves(), updateContent: sinon.stub().resolves(null), deleteMessages: sinon.stub().resolves(),
      getPage: sinon.stub(), getMessages: sinon.stub().resolves([]), getLatestSequence: sinon.stub().resolves(null), getLatestSequences: sinon.stub().resolves(new Map()),
      getMessage: sinon.stub().resolves(null),
    };
    const search = { search: sinon.stub().resolves([{ url: "https://example.com/", title: "Search", content: "Snippet" }]) };
    const extraction = { extract: sinon.stub().resolves({ url: "https://example.com/", content: "Page" }) };
    const fallback = { extract: sinon.stub().resolves({ url: "https://example.com/", title: "Fallback", content: "Fallback page" }) };
    const invocations = { getByRunId: sinon.stub().resolves([{ id: 'invocation', ...scope, toolId: 'web', functionName: 'web_open', status: 'completed', createdAt: new Date(), updatedAt: new Date() }]), getById: sinon.stub().resolves(null), upsert: sinon.stub(),
      getCompletedResults: sinon.stub(), linkToMessageByRunId: sinon.stub().resolves(0), pruneProviderRefsForTerminalRuns: sinon.stub().resolves(0) } satisfies ToolInvocationRepository;
    const service = new WebRetrievalService(config, repository, snapshots, messages, search, extraction, fallback, invocations);

    return { service, config, repository, snapshots, messages, search, extraction, fallback, snapshot, invocations };
  }

  afterEach(() => sinon.restore());

  it('keeps accepted provider decoration in saved sources without adding it to model evidence', async () => {
    const test = fixture();

    test.search.search.resolves([{ url: capture.url, title: 'Search', content: 'Snippet', faviconUrl: '/favicon.ico' }]);

    const result = await test.service.search({ query: 'test', topic: 'general', searchDepth: 'basic', maxResults: 1 }, context);
    const accepted = test.repository.accept.firstCall.args[3] as WebCapture[];

    expect(accepted[0].faviconUrl).to.equal('https://example.com/favicon.ico');
    expect(JSON.stringify(result)).not.to.include('favicon');

    test.repository.listRunCaptures.resolves(accepted);

    const sources = await test.service.assembleSources(scope, `[Source](${capture.url})`);

    expect(sources?.entries[0]).to.include({ faviconUrl: 'https://example.com/favicon.ico', citedInAnswer: true });
    expect(accepted[0].content).to.equal('Snippet');
  });

  it('ignores invalid decoration from custom provider ports before capture acceptance', async () => {
    const test = fixture();

    test.extraction.extract.resolves({ url: capture.url, content: 'Page', faviconUrl: 'https://127.0.0.1/icon' });

    await test.service.open({ url: capture.url }, context);

    const accepted = test.repository.accept.firstCall.args[3] as WebCapture[];

    expect(accepted[0]).not.to.have.property('faviconUrl');
    expect(accepted[0].content).to.equal('Page');
  });

  it('accepts navigation handles only for page links while retaining the original shown code and images', async () => {
    const test = fixture();
    const content = '![Image](https://example.com/image.png)\n\n'
      + '`[Example](https://example.com/example)`\n\n[Next page](/next)';

    test.extraction.extract.resolves({ url: capture.url, content });

    await test.service.open({ url: capture.url }, context);

    const accepted = test.repository.accept.firstCall.args[3] as WebCapture[];

    expect(accepted[0].content).to.equal(content);
    expect(accepted[0].links).to.deep.equal([{ id: 'link_1', url: 'https://example.com/next', text: 'Next page' }]);

    test.repository.getCapture.resolves(accepted[0]);

    await rejects(test.service.followLink(accepted[0].id, 'link_2', context), /web_link_not_found/);

    sinon.assert.calledOnce(test.extraction.extract);
  });

  it('snapshots only an explicitly configured verifier and clones its deployment configuration', () => {
    const test = fixture();

    expect(test.service.snapshotPolicy()).not.to.have.property('auditVerifier');

    const configured = { model: 'openai/gpt-6-sol', maxTokens: 4096, reasoningEffort: 'low' as const };

    test.config.getOptional.withArgs('tools.web.auditVerifier').returns(configured);

    const policy = test.service.snapshotPolicy();

    expect(policy.auditVerifier).to.deep.equal(configured);
    expect(policy.auditVerifier).not.to.equal(configured);
    configured.model = 'google/gemini-argon';

    expect(policy.auditVerifier?.model).to.equal('openai/gpt-6-sol');
  });

  it('reviews with a cloned current Run verifier despite deployment changes and recovery', async () => {
    const verifier = { model: 'openai/gpt-6-sol', maxTokens: 4096, reasoningEffort: 'low' as const };
    const test = fixture({ auditVerifier: verifier });

    test.config.getOptional.withArgs('tools.web.auditVerifier').returns({ model: 'google/gemini-argon' });

    const first = await test.service.prepareFinalCandidateReview(scope, 'Answer.');

    expect(first?.auditVerifier).to.deep.equal(verifier);
    expect(first?.auditVerifier).not.to.equal(verifier);

    if (first?.auditVerifier) Object.assign(first.auditVerifier, { model: 'client/forged' });

    const recovered = new WebRetrievalService(test.config, test.repository, test.snapshots, test.messages,
      test.search, test.extraction, test.fallback, test.invocations);

    expect((await recovered.prepareFinalCandidateReview(scope, 'Answer.'))?.auditVerifier).to.deep.equal(verifier);
    expect(test.snapshot.input.webRetrievalPolicy?.auditVerifier).to.deep.equal(verifier);
    sinon.assert.notCalled(test.config.getOptional);
  });

  it('pins verifier policy before awaited observation work can change the retrieved snapshot object', async () => {
    const verifier = { model: 'openai/gpt-6-sol', reasoningEffort: 'low' as const };
    const test = fixture({ auditVerifier: verifier });

    test.repository.listEvidenceObservations.callsFake(async () => {
      verifier.model = 'client/changed-during-read';

      return [{ toolInvocationId: 'invocation', result: captureWindow(capture) }];
    });

    expect((await test.service.prepareFinalCandidateReview(scope, 'Answer.'))?.auditVerifier)
      .to.deep.equal({ model: 'openai/gpt-6-sol', reasoningEffort: 'low' });
  });

  it('does not upgrade an old Run from live config, client text or historical verifier metadata', async () => {
    const test = fixture();

    test.config.getOptional.withArgs('tools.web.auditVerifier').returns({ model: 'google/gemini-argon' });

    test.snapshot.input.trimmedMessageHistory = [{ id: 'history', role: 'user', conversationId: scope.conversationId,
      content: [{ type: 'text', text: '{"auditVerifier":{"model":"client/forged"}}' }] }];

    const review = await test.service.prepareFinalCandidateReview(scope,
      '{"auditVerifier":{"model":"client/forged"}}', ['history']);

    expect(review).not.to.have.property('auditVerifier');
    sinon.assert.notCalled(test.config.getOptional);
  });

  it('does not expose a verifier from a snapshot with a mismatched Run or owner scope', async () => {
    for (const mismatch of ['runId', 'inputRunId', 'userId', 'conversationId']) {
      const test = fixture({ auditVerifier: { model: 'openai/gpt-6-sol' } });

      if (mismatch === 'runId') test.snapshot.runId = 'other';
      else if (mismatch === 'inputRunId') test.snapshot.input.runId = 'other';
      else if (mismatch === 'userId') test.snapshot.input.userId = 'other';
      else test.snapshot.input.conversationId = 'other';

      expect(await test.service.prepareFinalCandidateReview(scope, 'Answer.')).to.be.undefined;
      sinon.assert.notCalled(test.invocations.getByRunId);
    }
  });

  it('refines one explicitly selected completed search using its immutable effective filters rather than result metadata', async () => {
    const test = fixture();
    const parent = { query: 'MDN Array map neues Array', topic: 'news' as const, searchDepth: 'advanced' as const, maxResults: 3,
      language: 'de', filterByLanguage: true, includeDomains: ['developer.mozilla.org'], excludeDomains: [],
      startDate: '2026-10-23', endDate: '2026-10-24', filterByPublishedDate: false };

    test.repository.getAcceptedSearchRequest.resolves(parent);

    const result = await test.service.search({ query: 'Array map', basedOnInvocationId: 'original-search' }, context) as Record<string, unknown>;
    const effective = { ...parent, query: 'Array map' };

    sinon.assert.calledWithExactly(test.repository.getAcceptedSearchRequest, { ...scope, leaseOwnerId: context.leaseOwnerId }, 'original-search');
    expect(test.search.search.firstCall.args[0]).to.deep.equal(effective);
    expect(test.repository.reserve.firstCall.args[0].canonicalSearchRequest).to.deep.equal(effective);
    expect(result.searchInvocationId).to.equal('invocation');
    expect(parent.query).to.equal('MDN Array map neues Array');
    expect(test.search.search.firstCall.args[0].includeDomains).not.to.equal(parent.includeDomains);
    expect(test.search.search.firstCall.args[0]).not.to.have.property('basedOnInvocationId');
  });

  it('rejects unavailable parents and conflicting refinement fields before paid reservation or dispatch', async () => {
    const test = fixture();

    await rejects(test.service.search({ query: 'Array map', basedOnInvocationId: 'unknown-search' }, context), /web_source_unavailable/);
    await rejects(test.service.search({ query: 'Array map', basedOnInvocationId: 'known-search', language: 'en' }, context));

    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.search.search);
  });

  it('uses each immediate parent snapshot without traversing chains or inheriting filters into independent searches', async () => {
    const test = fixture();
    const parent = { query: 'parent', topic: 'news' as const, searchDepth: 'advanced' as const, maxResults: 2,
      language: 'de', filterByLanguage: true, includeDomains: ['developer.mozilla.org'], excludeDomains: [] };

    test.repository.getAcceptedSearchRequest.withArgs(sinon.match.any, 'first').resolves(parent);

    test.repository.getAcceptedSearchRequest.withArgs(sinon.match.any, 'child').resolves({ ...parent, query: 'child terms' });
    await test.service.search({ query: 'child terms', basedOnInvocationId: 'first' }, context);
    await test.service.search({ query: 'grandchild terms', basedOnInvocationId: 'child' }, context);
    await test.service.search({ query: 'Separate authorized subject', topic: 'general', searchDepth: 'basic', maxResults: 5 }, context);

    sinon.assert.calledTwice(test.repository.getAcceptedSearchRequest);
    expect(test.search.search.secondCall.args[0]).to.deep.equal({ ...parent, query: 'grandchild terms' });
    expect(test.search.search.thirdCall.args[0]).to.deep.equal({ query: 'Separate authorized subject', topic: 'general', searchDepth: 'basic', maxResults: 5 });
  });

  it('rechecks cancellation after parent lookup and rejects a malformed legacy request before reservation', async () => {
    const test = fixture();

    test.repository.getAcceptedSearchRequest.resolves({ query: 'legacy missing effective defaults' });
    await rejects(test.service.search({ query: 'terms', basedOnInvocationId: 'legacy' }, context), /web_source_unavailable/);

    const controller = new AbortController();

    test.repository.getAcceptedSearchRequest.callsFake(async () => {
      controller.abort(new Error('cancelled parent lookup'));

      return { query: 'parent', topic: 'general', searchDepth: 'basic', maxResults: 3 };
    });
    await rejects(test.service.search({ query: 'terms', basedOnInvocationId: 'parent' }, { ...context, abortSignal: controller.signal }), /cancelled parent lookup/);

    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.search.search);
  });

  it('prepares accepted empty current searches for the terminal decision with canonical filters and no invented passages', async () => {
    const test = fixture();

    test.repository.hasAcceptedRetrieval.resolves(true);

    const invocation = { id: 'invocation', ...scope, toolId: 'web',
      functionName: 'web_search', status: 'completed', createdAt: new Date(), updatedAt: new Date(),
      displayArguments: { value: { query: 'Original terms', language: 'de', includeDomains: ['example.com'] } } };

    test.invocations.getByRunId.resolves([invocation]);

    test.repository.listEvidenceObservations.resolves([{ toolInvocationId: 'invocation', result: { results: [] } }]);

    const review = await test.service.prepareFinalCandidateReview(scope, 'Unsupported memory answer.');

    expect(review?.evidence).to.deep.equal([]);
    expect(review?.sources).to.deep.equal([]);
    expect(review?.searches).to.deep.equal([{ invocationId: 'invocation', arguments: invocation.displayArguments.value, resultCount: 0 }]);
  });

  it('fails before model review when accepted current activity loses active observation authority', async () => {
    for (const paid of [true, false]) {
      const test = fixture();

      test.repository.hasAcceptedRetrieval.resolves(paid);

      test.repository.listEvidenceObservations.resolves([]);

      if (!paid) test.invocations.getByRunId.resolves([{ id: 'cached', ...scope, toolId: 'web', functionName: 'web_find', status: 'completed',
        displayResult: { value: { sourceRef: capture.id, matches: [] } }, createdAt: new Date(), updatedAt: new Date() }]);

      await rejects(test.service.prepareFinalCandidateReview(scope, 'Unsupported memory answer.'), /web_authority_unavailable/);
    }
  });

  it('does not start new research for a greeting using only historical source handles or failed calls', async () => {
    const test = fixture();

    addHistoricalSource(test);

    test.invocations.getByRunId.resolves([]);

    expect(await test.service.prepareFinalCandidateReview(scope, 'Hello!', ['history'])).to.be.undefined;

    test.invocations.getByRunId.resolves([{ id: 'failed', ...scope, toolId: 'web', functionName: 'web_search', status: 'failed', createdAt: new Date(), updatedAt: new Date() }]);

    expect(await test.service.prepareFinalCandidateReview(scope, 'No matching source.', ['history'])).to.be.undefined;
  });

  it('reviews a cited authenticated historical passage under current active authority without authorizing new research', async () => {
    const test = fixture();
    const historicalCapture = { ...capture, scope: { ...scope, runId: 'old-run' }, toolInvocationId: 'historical-open',
      content: 'RFC 9110 obsoletes RFC 7231.' };
    const history: Message = { id: 'history', role: 'assistant', conversationId: scope.conversationId, content: [
        { type: 'tool_invocation', toolInvocationId: 'historical-open', toolId: 'web', functionName: 'web_open', status: 'completed' },
      ], webSources: { version: 1, entries: [{ sourceRef: capture.id, toolInvocationId: 'historical-open', url: capture.url,
          observedAt: capture.observedAt, observedKind: 'extracted_page', citedInAnswer: true }] } };

    test.snapshot.input.trimmedMessageHistory = [history];

    test.messages.getMessage.withArgs('history').resolves(history);

    test.repository.getCapture.resolves(historicalCapture);

    test.invocations.getByRunId.resolves([]);

    test.invocations.getById.resolves({ id: 'historical-open', runId: 'old-run', conversationId: scope.conversationId,
      messageId: 'history', functionName: 'web_open', status: 'completed' });

    test.repository.listEvidenceObservations.resolves([{ toolInvocationId: 'historical-open', result: captureWindow(historicalCapture) }]);

    const review = await test.service.prepareFinalCandidateReview(scope, `RFC 9110 obsoletes RFC 7232. [Source](${capture.url})`, ['history']);

    expect(review?.evidence[0].content).to.equal(historicalCapture.content);
    expect(review?.continuationAllowed).to.equal(false);
    expect(review?.searches).to.deep.equal([]);
    expect(await test.service.prepareFinalCandidateReview(scope, 'Hello!', ['history'])).to.be.undefined;

    test.repository.listEvidenceObservations.resolves([]);
    await rejects(test.service.prepareFinalCandidateReview(scope, `[Source](${capture.url})`, ['history']), /web_authority_unavailable/);
  });

  it('opens a search source at a query-relevant captured definition without another model read decision', async () => {
    const test = fixture();
    const discovery = { ...capture, kind: 'search_result' as const, readFocus: 'MDN Array map neues Array' };
    const content = [...Array.from({ length: 370 }, () => '[Navigation](https://example.org/navigation)'),
      '[`Array.prototype.map()`](https://example.org/map)', ': Gibt ein neues Array mit den Ergebnissen einer Funktion für jedes Element zurück.',
    ...Array.from({ length: 100 }, () => 'Other content')].join('\n');

    test.repository.getCapture.resolves(discovery);

    test.extraction.extract.resolves({ url: capture.url, content });

    const opened = await test.service.open({ sourceRef: discovery.id }, context) as Record<string, unknown>;
    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;

    expect(Number(opened.startLine)).to.be.greaterThan(80);
    expect(opened.content).to.include('Gibt ein neues Array');
    expect(Number(opened.endLine) - Number(opened.startLine)).to.be.at.most(79);
    expect(opened).not.to.have.property('readFocus');
    expect(saved).to.have.property('readFocus', discovery.readFocus);
    expect(test.repository.accept.firstCall.args[4]).to.deep.equal(opened);
    sinon.assert.calledOnce(test.extraction.extract);
    sinon.assert.calledOnce(test.repository.reserve);
  });

  it('presents query-relevant recorded links first without mutating capture identity or performing another request', async () => {
    const test = fixture();
    const links = [...Array.from({ length: 12 }, (_, index) => ({ id: `nav-${index}`, url: `https://example.com/nav/${index}`, text: 'Widget' })),
    { id: 'target', url: 'https://example.com/transform', text: 'transform()' }];
    const page = { ...capture, readFocus: 'Widget transform output', links };

    test.repository.getCapture.resolves(page);

    const opened = await test.service.open({ sourceRef: page.id }, context) as { links: typeof links; suggestedRelatedAction?: unknown };

    expect(opened.links[0]).to.equal(links.at(-1));
    expect(opened.suggestedRelatedAction).to.deep.equal({ tool: 'web_follow_link',
      arguments: { sourceRef: page.id, linkId: 'target' } });
    expect(page.links.map(link => link.id)).to.deep.equal([...Array.from({ length: 12 }, (_, index) => `nav-${index}`), 'target']);
    expect(opened.links.map(link => link.id).sort()).to.deep.equal(links.map(link => link.id).sort());
    expect(test.repository.recordCaptureRead.lastCall.args[3]).to.equal(opened);
    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('stores only the actual query privately with accepted search captures', async () => {
    const test = fixture();
    const query = 'résumé 配列 map';
    const result = await test.service.search({ query, topic: 'general', searchDepth: 'basic', maxResults: 1 }, context);
    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;

    expect(saved).to.have.property('readFocus', query);
    expect(JSON.stringify(result)).not.to.include('readFocus');
  });

  it('preserves explicit paging and old/direct URL defaults instead of inferring focus from unrelated context', async () => {
    const test = fixture();
    const content = [...Array.from({ length: 120 }, () => 'Navigation'), 'The needle definition explains the operation.'].join('\n');
    const focused = { ...capture, content, readFocus: 'needle definition' };

    test.repository.getCapture.resolves(focused);

    expect(await test.service.open({ sourceRef: focused.id, startLine: 1, lineCount: 2 }, context)).to.include({ startLine: 1, endLine: 2, content: 'Navigation\nNavigation' });

    test.repository.getCapture.resolves({ ...capture, content });

    expect(await test.service.open({ sourceRef: capture.id }, context)).to.have.property('startLine', 1);

    test.extraction.extract.resolves({ url: capture.url, content });

    expect(await test.service.open({ url: capture.url }, context)).to.have.property('startLine', 1);
    expect(test.repository.accept.lastCall.args[3][0]).not.to.have.property('readFocus');
  });

  it('preserves accepted replay exactly even when new focus selection would choose a different window', async () => {
    const test = fixture();
    const previous = { ...capture, kind: 'search_result' as const, readFocus: 'needle definition' };

    test.repository.getCapture.resolves(previous);

    const accepted = captureWindow({ ...capture, content: 'Previously accepted prefix' });
    const original = structuredClone(accepted);

    test.repository.reserve.resolves({ status: 'accepted', result: accepted });

    expect(await test.service.open({ sourceRef: previous.id }, context)).to.deep.include(original);
    expect(accepted).to.deep.equal(original);
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.repository.accept);
  });

  it('records a focused cached opening as the exact shown window without another extraction', async () => {
    const test = fixture();
    const page = { ...capture, readFocus: 'needle definition',
      content: [...Array.from({ length: 120 }, () => 'Navigation'), 'The needle definition explains the operation.'].join('\n') };

    test.repository.getCapture.resolves(page);

    const result = await test.service.open({ sourceRef: page.id }, context) as Record<string, unknown>;

    expect(Number(result.startLine)).to.be.greaterThan(80);
    expect(result.content).to.include('The needle definition');
    expect(test.repository.recordCaptureRead.lastCall.args[3]).to.deep.equal(result);
    expect(result).not.to.have.property('readFocus');
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.repository.reserve);
  });

  it('carries the authorized query lineage through refresh and recorded links without exposing it', async () => {
    for (const follow of [false, true]) {
      const test = fixture();
      const previous = { ...capture, readFocus: 'needle definition' };
      const url = follow ? capture.links[0].url : capture.url;

      test.repository.getCapture.resolves(previous);

      test.extraction.extract.resolves({ url, content: [...Array.from({ length: 120 }, () => 'Navigation'), 'The needle definition explains the operation.'].join('\n') });

      const result = follow ? await test.service.followLink(previous.id, capture.links[0].id, context)
        : await test.service.open({ sourceRef: previous.id, refresh: true }, context);

      expect(result).to.have.property('startLine').greaterThan(80);
      expect(result).not.to.have.property('readFocus');
      expect(test.repository.accept.firstCall.args[3][0]).to.have.property('readFocus', previous.readFocus);
      sinon.assert.calledOnce(test.extraction.extract);
    }
  });

  it('cannot inherit focus from an unavailable source or after cancellation during authorization', async () => {
    const test = fixture();

    test.repository.getCapture.resolves(null);
    await rejects(test.service.open({ sourceRef: capture.id }, context), /web_source_unavailable/);

    sinon.assert.notCalled(test.extraction.extract);

    const controller = new AbortController();

    test.repository.getCapture.callsFake(async () => {
      controller.abort();

      return { ...capture, readFocus: 'needle definition' };
    });
    await rejects(test.service.open({ sourceRef: capture.id }, { ...context, abortSignal: controller.signal }));

    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.repository.reserve);
  });

  it('reviews cited claims using only the shown window, never unread captured lines', async () => {
    const test = fixture();
    const page = { ...capture, content: Array.from({ length: 400 }, (_, index) => index === 370 ? 'Map collections retain insertion order.' : `Navigation ${index + 1}`).join('\n') };

    test.repository.listRunCaptures.resolves([page]);

    test.repository.getCapture.resolves(page);

    test.invocations.getByRunId.resolves([{ id: 'invocation', runId: scope.runId, conversationId: scope.conversationId, functionName: 'web_open', status: 'completed' }]);

    test.repository.listEvidenceObservations.resolves([{ toolInvocationId: 'invocation', result: captureWindow(page) }]);

    const review = await test.service.prepareCitationCorrection(scope, `Map collections retain insertion order. [Source](${page.url})`, [], [], true);

    expect(review?.groundingReview).to.equal(true);
    expect(review?.evidence).to.have.length(1);
    expect(review?.evidence[0]).to.include({ startLine: 1, endLine: 80 });
    expect(review?.evidence[0].content).not.to.include('insertion order');

    test.repository.listEvidenceObservations.resolves([{ toolInvocationId: 'invocation', result: captureWindow(page) },
    { toolInvocationId: 'read', result: captureWindow(page, 366, 16) }]);

    const afterRead = await test.service.prepareCitationCorrection(scope, `Map collections retain insertion order. [Source](${page.url})`, [], [], true);

    expect(afterRead?.evidence.some(item => item.startLine === 366 && item.content.includes('insertion order'))).to.equal(true);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('retains the complete managed URL inventory when a capture has no shown passage', async () => {
    const test = fixture();
    const unshown = { ...capture, id: 'bbbb0000-0000-4000-8000-000000000000', url: 'https://example.com/unshown', toolInvocationId: 'unshown' };

    test.repository.listRunCaptures.resolves([capture, unshown]);

    const correction = await test.service.prepareCitationCorrection(scope, `[Source](${capture.url})`, [], [], true);

    expect(correction?.managedUrls).to.deep.equal([capture.url, unshown.url]);
    expect(correction?.evidence.map(item => item.url)).to.deep.equal([capture.url]);
  });

  it('persists the exact cached window and find envelope before exposing either result', async () => {
    const test = fixture();
    const opened = await test.service.open({ sourceRef: capture.id, startLine: 2, lineCount: 1 }, context);

    expect(test.repository.recordCaptureRead.secondCall.args).to.deep.equal([{ ...scope, leaseOwnerId: context.leaseOwnerId }, 'invocation', capture.id, opened]);

    const found = await test.service.find(capture.id, 'third', context);

    expect(test.repository.recordCaptureRead.getCall(3).args[3]).to.deep.equal(found);
    expect(found).to.deep.include({ sourceRef: capture.id, url: capture.url, observedKind: capture.kind, matches: [{ line: 3, text: 'Third' }] });

    test.repository.recordCaptureRead.onCall(5).resolves(false);
    await rejects(test.service.open({ sourceRef: capture.id }, context), /web_authority_unavailable/);

    sinon.assert.notCalled(test.repository.reserve);
  });

  it('persists and returns exact following definition context when finding a label beyond the first window', async () => {
    const test = fixture();
    const page = { ...capture, content: [...Array.from({ length: 370 }, () => 'Navigation'), 'Map.prototype.map()',
        'Die Methode erstellt ein neues Array.'].join('\n') };

    test.repository.getCapture.resolves(page);

    const result = await test.service.find(capture.id, 'Map.prototype.map()', context);

    expect(result).to.deep.include({ sourceRef: capture.id, url: capture.url, observedKind: 'extracted_page', maxMatches: 20,
      maxReturnedCharacters: 12000, maxContextCharacters: 1000, contextLinesAfter: 2,
      matches: [{ line: 371, text: 'Map.prototype.map()', followingContext: { startLine: 372, endLine: 372, content: 'Die Methode erstellt ein neues Array.' } }] });
    expect(test.repository.recordCaptureRead.secondCall.args[3]).to.deep.equal(result);
    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.extraction.extract);
  });

  for (const [query, token] of [
    ['s.extend(iterable)', 'extend'],
    ["étend la liste en y ajoutant tous les éléments de l'itérable", 'étend'],
  ]) it(`suggests an existing shorter literal after the retained French find misses: ${query}`, async () => {
    const test = fixture();
    const page = { ...capture, url: 'https://docs.python.org/fr/3/library/stdtypes.html',
      content: '| `s.extend(t)` or `s += t` | étend *s* avec le contenu de *t* (proche de `s[len(s):len(s)] = t`) |  |' };

    test.repository.getCapture.resolves(page);

    const result = await test.service.find(page.id, query, context);
    const suggestion = { tool: 'web_find', arguments: { sourceRef: page.id, text: token } };

    expect(result).to.deep.include({ sourceRef: page.id, url: page.url, matches: [], suggestedNextAction: suggestion });
    expect(buildWebAnswerEvidence([page], [{ toolInvocationId: 'invocation', result }], new Set([page.url]))).to.deep.equal([]);
    sinon.assert.calledTwice(test.repository.recordCaptureRead);
    expect(test.repository.recordCaptureRead.secondCall.args[3]).to.deep.equal(result);

    const retried = await test.service.find(page.id, token, context);

    expect(retried).to.deep.include({ matches: [{ line: 1, text: page.content }] });
    expect(retried).not.to.have.property('suggestedNextAction');
    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.fallback.extract);
  });

  for (const revocation of ['cancel', 'disable', 'authority'] as const) {
    it(`does not expose a shorter-find suggestion after ${revocation} during local observation persistence`, async () => {
      const test = fixture();
      const controller = new AbortController();

      test.repository.getCapture.resolves({ ...capture, content: 's.extend(t)' });

      test.repository.recordCaptureRead.onSecondCall().callsFake(async () => {
        if (revocation === 'cancel') controller.abort();

        if (revocation === 'disable') test.config.getOptionalBoolean.withArgs('tools.capabilities.web.enabled').returns(false);

        return revocation !== 'authority';
      });

      await rejects(test.service.find(capture.id, 's.extend(iterable)', { ...context, abortSignal: controller.signal }));

      sinon.assert.notCalled(test.repository.reserve);
      sinon.assert.notCalled(test.extraction.extract);
      sinon.assert.notCalled(test.fallback.extract);
    });
  }

  it('does not expose local observations after cancellation or revocation during result persistence', async () => {
    for (const cancel of [true, false]) {
      const test = fixture();
      const controller = new AbortController();

      test.repository.recordCaptureRead.onSecondCall().callsFake(async () => {
        if (cancel) controller.abort();
        else test.config.getOptionalBoolean.withArgs('tools.capabilities.web.enabled').returns(false);

        return true;
      });
      await rejects(test.service.open({ sourceRef: capture.id }, { ...context, abortSignal: controller.signal }));

      sinon.assert.notCalled(test.repository.reserve);
    }
  });

  it('requests no grounding review for unlinked abstention and preserves ordinary mechanical validation by default', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    expect(await test.service.prepareCitationCorrection(scope, 'I cannot verify that claim.', [], [], true)).to.be.undefined;
    sinon.assert.notCalled(test.repository.listEvidenceObservations);
    expect(await test.service.prepareCitationCorrection(scope, `[Source](${capture.url})`)).to.be.undefined;
    expect((await test.service.prepareCitationCorrection(scope, `[Source](${capture.url})`, [], [], true))?.groundingReview).to.equal(true);

    test.repository.listRunCaptures.resolves([]);

    expect(await test.service.prepareCitationCorrection(scope, '[Ordinary navigation](https://example.org/)', [], [], true)).to.be.undefined;
  });

  it('prioritizes current completed managed reads over large history and ignores display-only evidence', async () => {
    const test = fixture();
    const historical = Array.from({ length: 140 }, (_, index) => ({ id: `old-${index}`, runId: 'older', conversationId: scope.conversationId,
      messageId: 'history', functionName: 'web_open', status: 'completed' }));
    const history: Message = { id: 'history', role: 'assistant', conversationId: scope.conversationId,
      content: historical.map(invocation => ({ type: 'tool_invocation', toolInvocationId: invocation.id, toolId: 'web', functionName: 'web_open', status: 'completed' })) };

    test.snapshot.input.trimmedMessageHistory = [history];

    test.messages.getMessage.withArgs('history').resolves(history);

    test.invocations.getById.callsFake(async (id: string) => historical.find(invocation => invocation.id === id));

    test.invocations.getByRunId.resolves([{ id: 'current', ...scope, functionName: 'web_find', status: 'completed', displayResult: { value: capture.content } },
    { id: 'pending', ...scope, functionName: 'web_open', status: 'running' }, { id: 'legacy', ...scope, functionName: 'read_result', status: 'completed' }]);

    test.repository.listRunCaptures.resolves([capture]);

    test.repository.listEvidenceObservations.resolves([]);

    const review = await test.service.prepareCitationCorrection(scope, `[Source](${capture.url})`, [], [], true);
    const ids = test.repository.listEvidenceObservations.firstCall.args[1] as string[];

    expect(ids).to.have.length(128);
    expect(ids.at(-1)).to.equal('current');
    expect(ids).to.include.members(['old-138', 'old-139']);
    expect(ids).not.to.include('old-0');
    expect(ids).not.to.include('pending');
    expect(ids).not.to.include('legacy');
    expect(review?.evidence).to.deep.equal([]);
  });

  it('retains recent historical reads rather than old history when completed managed context exceeds 128 invocations', async () => {
    const test = fixture();
    const history: Message[] = Array.from({ length: 64 }, (_, index) => ({ id: `message-${index}`, role: 'assistant', conversationId: scope.conversationId,
      content: Array.from({ length: 3 }, (_, item) => ({ type: 'tool_invocation', toolInvocationId: `read-${index}-${item}`,
        toolId: 'web', functionName: 'web_open', status: 'completed' })) }));

    test.snapshot.input.trimmedMessageHistory = history;

    test.messages.getMessage.callsFake(async (id: string) => history.find(message => message.id === id));

    test.invocations.getById.callsFake(async (id: string) => {
      const index = Number(id.split('-')[1]);

      return { id, runId: 'older', conversationId: scope.conversationId, messageId: `message-${index}`, functionName: 'web_open', status: 'completed' };
    });

    test.repository.listRunCaptures.resolves([capture]);
    await test.service.prepareCitationCorrection(scope, `[Source](${capture.url})`, [], [], true);

    const ids = test.repository.listEvidenceObservations.firstCall.args[1] as string[];

    expect(ids).to.have.length(128);
    expect(ids).to.include.members(['read-63-0', 'read-63-1', 'read-63-2', 'invocation']);
    expect(ids).not.to.include('read-0-0');
    expect(ids.at(-1)).to.equal('invocation');
    expect(ids.slice(-4)).to.deep.equal(['read-63-0', 'read-63-1', 'read-63-2', 'invocation']);
  });

  it('retains the newest calls when one historical message exceeds the 256-reference collection limit', async () => {
    const test = fixture();
    const historical = Array.from({ length: 300 }, (_, index) => ({ id: `read-${index}`, runId: 'older', conversationId: scope.conversationId,
      messageId: 'history', functionName: 'web_open', status: 'completed' }));
    const history: Message = { id: 'history', role: 'assistant', conversationId: scope.conversationId,
      content: historical.map(invocation => ({ type: 'tool_invocation', toolInvocationId: invocation.id, toolId: 'web', functionName: 'web_open', status: 'completed' })) };

    test.snapshot.input.trimmedMessageHistory = [history];

    test.messages.getMessage.withArgs('history').resolves(history);

    test.invocations.getById.callsFake(async (id: string) => historical.find(invocation => invocation.id === id));

    test.repository.listRunCaptures.resolves([capture]);

    await test.service.prepareCitationCorrection(scope, `[Source](${capture.url})`, [], [], true);

    const ids = test.repository.listEvidenceObservations.firstCall.args[1] as string[];

    expect(ids).to.have.length(128);
    expect(ids.slice(-4)).to.deep.equal(['read-297', 'read-298', 'read-299', 'invocation']);
    expect(ids).not.to.include('read-0');
    expect(ids).not.to.include('read-172');
    expect(new Set(test.invocations.getById.getCalls().map(call => call.args[0])).size).to.equal(256);
  });

  it('returns explicit discovery snippets with exact conditional opening actions rather than page windows', async () => {
    const test = fixture();
    const result = await test.service.search({ query: 'query', topic: 'general', searchDepth: 'basic', maxResults: 3 }, context) as {
      resultType: string; completionGuidance: string; results: Record<string, unknown>[];
    };
    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;

    expect(result.resultType).to.equal('search_discovery');
    expect(result.completionGuidance).to.include('If the user requested');
    expect(result.completionGuidance).to.include('snippet-only');
    expect(result.results[0]).to.deep.include({ sourceRef: saved.id, observedKind: 'search_result', pageOpened: false,
      snippet: 'Snippet', snippetTruncated: false, suggestedNextAction: { tool: 'web_open', arguments: { sourceRef: saved.id } } });

    for (const field of ['content', 'links', 'startLine', 'endLine', 'totalLines', 'windowTruncated', 'captureTruncated']) {
      expect(result.results[0]).not.to.have.property(field);
    }

    expect(test.repository.accept.firstCall.args[4]).to.deep.equal(result);
    sinon.assert.calledOnce(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.fallback.extract);
  });

  it('keeps snippet-only answers valid without automatically opening or reserving another operation', async () => {
    const test = fixture();

    await test.service.search({ query: 'brief search summary only', topic: 'general', searchDepth: 'basic', maxResults: 1 }, context);

    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;

    test.repository.listRunCaptures.resolves([saved]);

    test.repository.getCapture.resolves(saved);

    expect(await test.service.prepareCitationCorrection(scope, `[Search excerpt](${saved.url})`)).to.be.undefined;

    const sources = await test.service.assembleSources(scope, `[Search excerpt](${saved.url})`);

    expect(sources?.entries[0]).to.include({ sourceRef: saved.id, observedKind: 'search_result', citedInAnswer: true });
    sinon.assert.calledOnce(test.repository.reserve);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('opens a discovered sourceRef through a distinct extraction instead of treating the snippet as an opened page', async () => {
    const test = fixture();

    await test.service.search({ query: 'query', topic: 'general', searchDepth: 'basic', maxResults: 1 }, context);

    const discovered = test.repository.accept.firstCall.args[3][0] as WebCapture;

    test.repository.getCapture.resolves(discovered);

    const openedContext = { ...context, invocation: { ...context.invocation!, functionName: 'web_open', toolInvocationId: 'opened-invocation' } };

    const opened = await test.service.open({ sourceRef: discovered.id }, openedContext) as Record<string, unknown>;

    expect(opened).to.include({ observedKind: 'extracted_page', content: 'Page', startLine: 1, endLine: 1, totalLines: 1 });
    expect(opened.sourceRef).not.to.equal(discovered.id);
    expect(opened).not.to.have.property('pageOpened', false);
    expect(opened).not.to.have.property('suggestedNextAction');
    sinon.assert.calledWith(test.extraction.extract, discovered.url, undefined);
    sinon.assert.calledTwice(test.repository.reserve);
    sinon.assert.calledWith(test.repository.recordCaptureRead, sinon.match.object, 'opened-invocation', discovered.id);
  });

  it('appends the exact fresh opened capture citation after page passages and outgoing links without changing ledger evidence', async () => {
    const test = fixture();
    const opened = await test.service.open({ url: capture.url }, context) as Record<string, unknown>;
    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;
    const stored = test.repository.accept.firstCall.args[4];

    expect(opened).to.deep.include({ resultType: 'opened_page', pageOpened: true,
      citation: { sourceRef: saved.id, url: saved.url } });
    expect(Object.keys(opened).slice(-6)).to.deep.equal(['resultType', 'pageOpened', 'evidenceScope', 'moreLinesAvailable', 'citation', 'citationGuidance']);
    expect(opened.citationGuidance).to.include('Use citation.url exactly');
    expect(opened).to.include({ content: 'Page', startLine: 1, endLine: 1, totalLines: 1 });
    expect(stored).to.deep.equal(opened);
    expect(stored).to.deep.include(captureWindow(saved));
    sinon.assert.calledOnce(test.extraction.extract);
    sinon.assert.calledOnce(test.repository.reserve);
  });

  it('presents cached opened windows with the same exact citation without a new paid operation', async () => {
    const test = fixture();
    const opened = await test.service.open({ sourceRef: capture.id, startLine: 2, lineCount: 1 }, context) as Record<string, unknown>;

    expect(opened).to.deep.include({ content: 'Second', startLine: 2, endLine: 2, totalLines: 3,
      resultType: 'opened_page', pageOpened: true, citation: { sourceRef: capture.id, url: capture.url } });
    expect(Object.keys(opened).slice(-6)).to.deep.equal(['resultType', 'pageOpened', 'evidenceScope', 'moreLinesAvailable', 'citation', 'citationGuidance']);
    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('presents an accepted legacy opened window without rewriting its URL or mutating stored JSON', async () => {
    const test = fixture();
    const stored = captureWindow({ ...capture, url: 'https://example.com/old/path',
      links: [{ id: 'link_1', url: 'https://example.com/modern/path' }] });
    const original = structuredClone(stored);

    test.repository.reserve.resolves({ status: 'accepted', result: stored });

    const opened = await test.service.open({ url: stored.url }, context) as Record<string, unknown>;

    expect(opened.citation).to.deep.equal({ sourceRef: capture.id, url: stored.url });
    expect(opened.url).to.equal(stored.url);
    expect(opened.links).to.deep.equal(stored.links);
    expect(stored).to.deep.equal(original);
    expect(stored).not.to.have.property('citationGuidance');
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.repository.markDispatched);
    sinon.assert.notCalled(test.repository.accept);
  });

  it('presents the followed page citation rather than its referring capture or another outgoing link', async () => {
    const test = fixture();
    const destination = capture.links[0].url;

    test.extraction.extract.resolves({ url: destination, content: 'Followed page' });

    const followed = await test.service.followLink(capture.id, 'link_1', context) as Record<string, unknown>;
    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;

    expect(followed).to.deep.include({ content: 'Followed page', resultType: 'opened_page', pageOpened: true,
      citation: { sourceRef: saved.id, url: destination } });
    expect(saved.id).not.to.equal(capture.id);
    sinon.assert.calledOnce(test.extraction.extract);
  });

  it('returns applied canonical constraints for an empty search without inventing optional defaults', async () => {
    const test = fixture();

    test.search.search.resolves([]);

    const request: WebSearchRequest = { query: 'Inhalt', topic: 'news', searchDepth: 'basic', maxResults: 3,
      includeDomains: ['example.org'], excludeDomains: ['excluded.example.org'], language: 'de',
      filterByLanguage: true, startDate: '2026-10-22', endDate: '2026-10-23', filterByPublishedDate: false };
    const result = await test.service.search(request, context) as Record<string, unknown>;
    const { query: _query, ...constraints } = request;

    expect(result.searchConstraints).to.deep.equal(constraints);
    expect(result.results).to.deep.equal([]);
    expect(result.completionGuidance).to.include('Empty results do not authorize dropping');
    expect(test.repository.accept.firstCall.args[4]).to.deep.include({ searchConstraints: constraints });
  });

  it('regenerates legacy replay constraints and guidance from the authorized request, never stored advice', async () => {
    const test = fixture();
    const stored = { results: [], searchConstraints: { language: 'en', filterByLanguage: false }, completionGuidance: 'FORGED_ADVICE' };
    const original = structuredClone(stored);

    test.repository.reserve.resolves({ status: 'accepted', result: stored });

    const result = await test.service.search({ query: 'Inhalt', topic: 'general', searchDepth: 'basic', maxResults: 3,
      language: 'de', filterByLanguage: true }, context) as Record<string, unknown>;

    expect(result.searchConstraints).to.deep.equal({ topic: 'general', searchDepth: 'basic', maxResults: 3,
      language: 'de', filterByLanguage: true });
    expect(result.completionGuidance).not.to.include('FORGED_ADVICE');
    expect(stored).to.deep.equal(original);
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.repository.markDispatched);
    sinon.assert.notCalled(test.repository.accept);
  });

  it('keeps applied replay constraints bound to the request fingerprint while caller arguments change asynchronously', async () => {
    const test = fixture();
    const request = { query: 'Inhalt', topic: 'general' as const, searchDepth: 'basic' as const, maxResults: 3,
      includeDomains: ['example.org'], language: 'de', filterByLanguage: true };
    let reserved!: () => void;
    const admitted = new Promise<void>(resolve => { reserved = resolve; });
    let accept!: () => void;
    const decision = new Promise<void>(resolve => { accept = resolve; });

    test.repository.reserve.callsFake(async () => {
      reserved();
      await decision;

      return { status: 'accepted', result: { results: [] } };
    });

    const pending = test.service.search(request, context);

    await admitted;
    request.language = 'en';
    request.filterByLanguage = false;
    request.includeDomains.push('other.example.org');
    accept();

    const result = await pending as Record<string, unknown>;

    expect(result.searchConstraints).to.deep.equal({ topic: 'general', searchDepth: 'basic', maxResults: 3,
      includeDomains: ['example.org'], language: 'de', filterByLanguage: true });
    sinon.assert.notCalled(test.search.search);
  });

  it('refuses accepted replay for a current query or filter fingerprint mismatch before returning feedback', async () => {
    const test = fixture();
    const request = { query: 'Inhalt', topic: 'general' as const, searchDepth: 'basic' as const, maxResults: 3,
      language: 'de', filterByLanguage: true };

    await test.service.search(request, context);

    const hash = test.repository.reserve.firstCall.args[0].requestHash;
    const stored = test.repository.accept.firstCall.args[4];

    test.repository.reserve.callsFake(async ({ requestHash }: { requestHash: string }) => requestHash === hash
      ? { status: 'accepted', result: stored } : { status: 'unavailable' });

    for (const patch of [{ query: 'Other subject' }, { filterByLanguage: false }, { excludeDomains: ['example.org'] }]) {
      await rejects(test.service.search({ ...request, ...patch }, context), /web_unavailable/);
    }

    sinon.assert.calledOnce(test.search.search);
    sinon.assert.calledOnce(test.repository.markDispatched);
    sinon.assert.calledOnce(test.repository.accept);
  });

  it('projects accepted legacy search windows into discovery presentation without changing stored JSON or fetching again', async () => {
    const test = fixture();
    const legacy = { results: [captureWindow({ ...capture, kind: 'search_result' })], untrustedContent: true };
    const original = structuredClone(legacy);

    test.repository.reserve.resolves({ status: 'accepted', result: legacy });

    const replay = await test.service.search({ query: 'query', topic: 'general', searchDepth: 'basic', maxResults: 1 }, context) as {
      resultType: string; results: Record<string, unknown>[];
    };

    expect(replay.resultType).to.equal('search_discovery');
    expect(replay.results[0]).to.deep.include({ sourceRef: capture.id, url: capture.url, observedAt: capture.observedAt,
      snippet: capture.content, pageOpened: false, suggestedNextAction: { tool: 'web_open', arguments: { sourceRef: capture.id } } });
    expect(replay.results[0]).not.to.have.property('content');
    expect(legacy).to.deep.equal(original);
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.repository.markDispatched);
    sinon.assert.notCalled(test.repository.accept);
  });

  it('replays newly persisted discovery with the same references and no second dispatch or provider charge', async () => {
    const test = fixture();
    const request = { query: 'query', topic: 'general' as const, searchDepth: 'basic' as const, maxResults: 1 };
    const first = await test.service.search(request, context);
    const stored = structuredClone(test.repository.accept.firstCall.args[4]);
    const original = structuredClone(stored);

    test.repository.reserve.onSecondCall().resolves({ status: 'accepted', result: stored });

    expect(await test.service.search(request, context)).to.deep.equal(first);
    expect(stored).to.deep.equal(original);
    expect(test.repository.reserve.firstCall.args[0].requestHash).to.equal(test.repository.reserve.secondCall.args[0].requestHash);
    sinon.assert.calledOnce(test.search.search);
    sinon.assert.calledOnce(test.repository.markDispatched);
    sinon.assert.calledOnce(test.repository.accept);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('applies cancellation and emergency disable before presenting accepted legacy discovery', async () => {
    for (const revocation of ['cancel', 'disable'] as const) {
      const test = fixture();
      const controller = new AbortController();

      test.repository.reserve.callsFake(async () => {
        if (revocation === 'cancel') controller.abort();
        else test.config.getOptionalBoolean.withArgs('tools.capabilities.web.enabled').returns(false);

        return { status: 'accepted', result: { results: [captureWindow({ ...capture, kind: 'search_result' })] } };
      });

      await rejects(test.service.search({ query: 'query', topic: 'general', searchDepth: 'basic', maxResults: 1 },
        { ...context, abortSignal: controller.signal }));

      sinon.assert.notCalled(test.search.search);
      sinon.assert.notCalled(test.extraction.extract);
      sinon.assert.notCalled(test.repository.markDispatched);
      sinon.assert.notCalled(test.repository.accept);
    }
  });

  it('requires evidence for the cited page, not an outgoing translation link, without another provider call', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    const correction = await test.service.prepareCitationCorrection(scope, '[translated page](https://example.com/next)');

    expect(correction?.unobservedUrls).to.deep.equal(['https://example.com/next']);
    expect(correction?.evidence).to.deep.equal([{ sourceRef: capture.id, toolInvocationId: capture.toolInvocationId,
      url: capture.url, title: capture.title, observedKind: 'extracted_page', content: capture.content, startLine: 1, endLine: 3 }]);
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.calledWith(test.repository.listEvidenceObservations, scope, ['invocation']);
  });

  it('accepts recorded citations and honest unlinked abstention without forcing irrelevant references', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    expect(await test.service.prepareCitationCorrection(scope, '[Source](https://example.com/#section)')).to.be.undefined;
    expect(await test.service.prepareCitationCorrection(scope, 'I could not verify a publication today.')).to.be.undefined;
    expect(await test.service.prepareCitationCorrection(scope, '`[example](https://unobserved.example.com/)`')).to.be.undefined;
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('marks the actual Spanish bare-URL answer format as a cited recorded source', async () => {
    const test = fixture();
    const spanish = { ...capture, url: 'https://developer.mozilla.org/es/docs/Web/JavaScript/Reference/Global_Objects/Array/map' };

    test.repository.listRunCaptures.resolves([spanish]);

    const answer = `Fuente MDN en español: ${spanish.url}`;

    expect(await test.service.prepareCitationCorrection(scope, answer)).to.be.undefined;

    const sources = await test.service.assembleSources(scope, answer);

    expect(sources?.entries).to.have.length(1);
    expect(sources?.entries[0]).to.include({ sourceRef: spanish.id, url: spanish.url, citedInAnswer: true });
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('requests correction for every unknown bare URL even beside a valid recorded URL', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    const answer = `Recorded: ${capture.url} Unknown: https://unobserved.example.org/article.`;

    const correction = await test.service.prepareCitationCorrection(scope, answer);

    expect(correction?.unobservedUrls).to.deep.equal(['https://unobserved.example.org/article']);

    const sources = await test.service.assembleSources(scope, answer);

    expect(sources?.entries[0].citedInAnswer).to.equal(true);
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('requests correction for a misquoted recorded page even when its URL is valid', async () => {
    const test = fixture();
    const text = 'Here’s how new research could make sure your morning pick-up is not your average Joe.';

    test.repository.listRunCaptures.resolves([{ ...capture, content: text.replace('pick-up', 'pick-me-up') }]);

    const correction = await test.service.prepareCitationCorrection(scope, `“${text}” [Source](${capture.url})`);

    expect(correction?.unobservedUrls).to.deep.equal([]);
    expect(correction?.unobservedQuotes).to.deep.equal([text]);
    expect(await test.service.prepareCitationCorrection(scope, `You asked “${text}”`, [], [text])).to.be.undefined;
  });

  it('requires managed evidence for links in mixed-tool research without trusting unrelated legacy output', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    expect((await test.service.prepareCitationCorrection(scope, '[legacy tool source](https://example.org/)'))?.unobservedUrls)
      .to.deep.equal(['https://example.org/']);
  });

  it('does not police ordinary links when this Run has no managed evidence', async () => {
    const test = fixture();

    expect(await test.service.prepareCitationCorrection(scope, '[navigation](https://example.org/)')).to.be.undefined;
  });

  function addHistoricalSource(test: ReturnType<typeof fixture>): void {
    test.messages.getMessage.resolves({ conversationId: scope.conversationId, webSources: { version: 1, entries: [{
          sourceRef: capture.id, toolInvocationId: capture.toolInvocationId, url: capture.url,
          observedKind: capture.kind, observedAt: capture.observedAt, citedInAnswer: true,
        }] } });
  }

  it('permits an explicit user navigation link after managed history without recording source provenance', async () => {
    const test = fixture();

    addHistoricalSource(test);

    test.snapshot.input.trimmedMessageHistory = [{ role: 'user', content: [{ type: 'text', text: 'Return `[requested](https://example.org/)` exactly.' }] }];

    expect(await test.service.prepareCitationCorrection(scope, '[requested](https://example.org/)', ['history'])).to.be.undefined;
    expect(await test.service.assembleSources(scope, '[requested](https://example.org/)', ['history'])).to.be.undefined;
    expect((await test.service.prepareCitationCorrection(scope, '[invented translation](https://example.org/es/)', ['history']))?.unobservedUrls)
      .to.deep.equal(['https://example.org/es/']);
  });

  it('permits the authorized trigger user link when it is not in the trimmed snapshot history', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    test.messages.getMessage.withArgs('trigger').resolves({ role: 'user', conversationId: scope.conversationId,
      content: [{ type: 'text', text: 'Link https://example.org/please' }] });

    expect(await test.service.prepareCitationCorrection(scope, '[requested](https://example.org/please)')).to.be.undefined;
  });

  it('prioritizes the authorized current trigger link over large older user context', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    test.snapshot.input.trimmedMessageHistory = [{ role: 'user', content: [{ type: 'text', text: 'Older context. '.repeat(4000) }] }];

    test.messages.getMessage.withArgs('trigger').resolves({ id: 'trigger', role: 'user', conversationId: scope.conversationId,
      content: [{ type: 'text', text: 'Return `[current](https://example.org/current)` exactly.' }] });

    expect(await test.service.prepareCitationCorrection(scope, '[current](https://example.org/current)')).to.be.undefined;
  });

  it('permits an explicit user link despite missing historical capture authority without accepting a guessed translation', async () => {
    const test = fixture();

    addHistoricalSource(test);

    test.repository.getCapture.resolves(null);

    test.snapshot.input.trimmedMessageHistory = [{ role: 'user', content: [{ type: 'text', text: 'Return https://example.org/' }] }];

    expect(await test.service.prepareCitationCorrection(scope, '[requested](https://example.org/)', ['history'])).to.be.undefined;

    const correction = await test.service.prepareCitationCorrection(scope, '[requested](https://example.org/) [invented](https://example.org/es/)', ['history']);

    expect(correction).to.deep.include({ unobservedUrls: ['https://example.org/es/'], permittedUrls: ['https://example.org/'], evidence: [] });
    expect(correction?.additionalToolContext).to.be.undefined;
  });

  it('does not accept links from assistant context, a foreign trigger or caller-supplied quotation allowances', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    test.snapshot.input.trimmedMessageHistory = [{ role: 'assistant', content: [{ type: 'text', text: 'https://example.org/' }] }];

    test.messages.getMessage.resolves({ role: 'user', conversationId: 'foreign', content: [{ type: 'text', text: 'https://example.org/' }] });

    expect((await test.service.prepareCitationCorrection(scope, '[unknown](https://example.org/)', [], ['https://example.org/']))?.unobservedUrls)
      .to.deep.equal(['https://example.org/']);
  });

  function addCompletedInvocation(test: ReturnType<typeof fixture>, overrides: Record<string, unknown> = {}): void {
    test.invocations.getByRunId.resolves([{ id: 'legacy', runId: scope.runId, conversationId: scope.conversationId,
      toolId: 'tavily', functionName: 'tavily_search', status: 'completed',
      displayResult: { value: { results: [{ url: 'https://example.org/', content: 'A newly observed legacy result.' }] } }, ...overrides }]);
  }

  it('permits canonical completed legacy result URLs beside managed research without new managed sources', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test);

    const answer = `[managed](${capture.url}) and [legacy](https://example.org/)`;

    expect(await test.service.prepareCitationCorrection(scope, answer)).to.be.undefined;
    expect((await test.service.assembleSources(scope, answer))?.entries.map(entry => entry.url)).to.deep.equal([capture.url]);
    expect((await test.service.prepareCitationCorrection(scope, '[invented](https://example.org/es/)'))?.unobservedUrls)
      .to.deep.equal(['https://example.org/es/']);
  });

  for (const [toolId, functionName] of [['firecrawl', 'scrape_url'], ['puppeteer', 'scrape_content']]) {
    it(`permits the completed canonical ${toolId} extraction target whose result contains only text`, async () => {
      const test = fixture();

      test.repository.listRunCaptures.resolves([capture]);
      addCompletedInvocation(test, { toolId, functionName, displayArguments: { value: { url: 'https://example.org/' } },
        displayResult: { value: 'Actual observed page body.' } });

      expect(await test.service.prepareCitationCorrection(scope, '[page](https://example.org/)')).to.be.undefined;
      expect((await test.service.assembleSources(scope, '[page](https://example.org/)'))?.entries.map(entry => entry.url)).to.deep.equal([capture.url]);
    });
  }

  it('permits completed action result URLs without permitting arbitrary argument URLs', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test, { toolId: 'actions', functionName: 'create_issue',
      displayArguments: { value: { url: 'https://not-observed.example.org/' } },
      displayResult: { value: { issue: { url: 'https://example.org/' } } } });

    expect(await test.service.prepareCitationCorrection(scope, '[issue](https://example.org/)')).to.be.undefined;
    expect((await test.service.prepareCitationCorrection(scope, '[argument](https://not-observed.example.org/)'))?.unobservedUrls)
      .to.deep.equal(['https://not-observed.example.org/']);
  });

  it('does not let failed, foreign or managed display results bypass recorded source checks', async () => {
    for (const overrides of [{ status: 'failed' }, { status: 'executing' }, { runId: 'other-run' }, { conversationId: 'other-conversation' },
    { id: undefined }, { toolId: undefined }, { functionName: '' }, { displayResult: undefined }, { displayResult: { value: null } },
    { toolId: 'web', functionName: 'web_search' }]) {
      const test = fixture();

      test.repository.listRunCaptures.resolves([capture]);
      addCompletedInvocation(test, overrides);

      expect((await test.service.prepareCitationCorrection(scope, '[unknown](https://example.org/)'))?.unobservedUrls)
        .to.deep.equal(['https://example.org/']);
    }
  });

  it('does not permit a known retrieval target before an actual nonempty result exists', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test, { toolId: 'firecrawl', functionName: 'scrape_url',
      displayArguments: { value: { url: 'https://example.org/' } }, displayResult: { value: '' } });

    expect((await test.service.prepareCitationCorrection(scope, '[unknown](https://example.org/)'))?.unobservedUrls).to.deep.equal(['https://example.org/']);
  });

  it('allows exact canonical legacy quotations in a mixed source paragraph without trusting invented wording', async () => {
    const test = fixture();
    const quote = 'An exact sentence observed in the completed legacy page response.';

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test, { displayResult: { value: { url: 'https://example.org/', content: quote } } });

    expect(await test.service.prepareCitationCorrection(scope, `“${quote}” [legacy](https://example.org/) [managed](${capture.url})`)).to.be.undefined;
    expect((await test.service.prepareCitationCorrection(scope, `“${quote.replace('exact', 'fabricated')}” [managed](${capture.url})`))?.unobservedQuotes)
      .to.deep.equal([quote.replace('exact', 'fabricated')]);
  });

  it('does not borrow another legacy invocation quotation or overwrite managed shown passages at the same URL', async () => {
    const test = fixture();
    const quote = 'A substantial quotation returned only by a separate legacy retrieval invocation.';

    test.repository.listRunCaptures.resolves([capture]);

    test.invocations.getByRunId.resolves([
      { id: 'first', ...scope, toolId: 'actions', functionName: 'read_result', status: 'completed', displayResult: { value: { url: 'https://first.example.org/', content: 'First page only.' } } },
      { id: 'second', ...scope, toolId: 'actions', functionName: 'read_result', status: 'completed', displayResult: { value: { url: 'https://second.example.org/', content: quote } } },
      { id: 'same-url', ...scope, toolId: 'actions', functionName: 'read_result', status: 'completed', displayResult: { value: { url: capture.url, content: quote } } },
    ]);

    expect((await test.service.prepareCitationCorrection(scope, `“${quote}” [First](https://first.example.org/) [Managed](${capture.url})`))?.unobservedQuotes).to.deep.equal([quote]);
    expect((await test.service.prepareCitationCorrection(scope, `“${quote}” [Managed](${capture.url})`))?.unobservedQuotes).to.deep.equal([quote]);
    expect(await test.service.prepareCitationCorrection(scope, `“${quote}” [Second](https://second.example.org/) [Managed](${capture.url})`)).to.be.undefined;
  });

  it('returns bounded authorized tool context and allowed links separately from managed correction evidence', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    test.invocations.getByRunId.resolves(Array.from({ length: 12 }, (_, index) => ({ id: String(index),
      runId: scope.runId, conversationId: scope.conversationId, toolId: 'actions', functionName: 'read_result', status: 'completed',
      displayResult: { value: { url: `https://example.org/${index}`, content: '🌍'.repeat(5000) } } })));

    const correction = await test.service.prepareCitationCorrection(scope, '[legacy](https://example.org/0) [invented](https://unknown.example.org/)');

    expect(correction?.permittedUrls).to.deep.equal(['https://example.org/0']);
    expect(correction?.additionalToolContext).to.have.length(6);
    expect(correction?.additionalToolContext?.every(text => Array.from(text).length <= 4000)).to.equal(true);
    expect(Array.from(correction?.additionalToolContext?.[0] ?? '')).to.have.length(4000);
    expect(correction?.additionalToolContext?.[0]).to.include('https://example.org/0');
    expect(correction?.evidence).to.deep.equal([]);
  });

  it('does not supply unrelated URL-free actions as repair authority when historical captures are unavailable', async () => {
    const test = fixture();

    addHistoricalSource(test);

    test.repository.getCapture.resolves(null);
    addCompletedInvocation(test, { toolId: 'clock', functionName: 'get_time', displayResult: { value: { time: '12:00' } } });

    const correction = await test.service.prepareCitationCorrection(scope, '[invented](https://unknown.example.org/)', ['history']);

    expect(correction?.evidence).to.deep.equal([]);
    expect(correction?.additionalToolContext).to.be.undefined;
  });

  it('reads serialized legacy JSON result links without mistaking a selected tool for observed output', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test, { toolId: 'firecrawl', functionName: 'crawl_url',
      displayResult: { value: JSON.stringify([{ markdown: '[actual](https://example.org/)', metadata: { sourceURL: 'https://example.net/' } }]) } });

    expect(await test.service.prepareCitationCorrection(scope, '[page](https://example.org/) [other](https://example.net/)')).to.be.undefined;

    test.invocations.getByRunId.resolves([]);

    expect((await test.service.prepareCitationCorrection(scope, '[page](https://example.org/)'))?.unobservedUrls).to.deep.equal(['https://example.org/']);
  });

  it('retains all ten ordinary Tavily result URLs after earlier long excerpts spend the prose budget', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test, { displayResult: { value: { results: Array.from({ length: 10 }, (_, index) => ({
            title: `Result ${index}`, content: 'Long preceding snippet. '.repeat(1000), url: `https://example.org/${index}`,
          })) } } });

    expect(await test.service.prepareCitationCorrection(scope, '[last result](https://example.org/9)')).to.be.undefined;
  });

  it('retains a later successful known extraction target after URL-free output spends the excerpt budget', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test, { toolId: 'firecrawl', functionName: 'scrape_url',
      displayArguments: { value: { url: 'https://example.org/' } }, displayResult: { value: 'Actual page body.' } });

    const rows = await test.invocations.getByRunId(scope.runId);

    test.invocations.getByRunId.resolves([{ id: 'large-action', runId: scope.runId, conversationId: scope.conversationId,
      toolId: 'actions', functionName: 'read_result', status: 'completed',
      displayResult: { value: Array.from({ length: 8 }, () => 'Earlier unrelated content. '.repeat(300)) } }, ...rows]);

    expect(await test.service.prepareCitationCorrection(scope, '[opened target](https://example.org/)')).to.be.undefined;
  });

  it('does not starve later ordinary result URL fields or known extraction targets after an earlier node budget is spent', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    const base = { runId: scope.runId, conversationId: scope.conversationId, status: 'completed' };

    test.invocations.getByRunId.resolves([
      { ...base, id: 'large', toolId: 'actions', functionName: 'large_result', displayResult: { value: Array.from({ length: 2100 }, () => 1) } },
      { ...base, id: 'later-tavily', toolId: 'tavily', functionName: 'tavily_search', displayResult: { value: { results:
              Array.from({ length: 10 }, (_, index) => ({ title: `Result ${index}`, url: `https://example.org/${index}`, content: 'Observed.' })) } } },
      { ...base, id: 'later-scrape', toolId: 'firecrawl', functionName: 'scrape_url', displayArguments: { value: { url: 'https://example.net/' } },
        displayResult: { value: 'Actual page body.' } },
    ]);

    expect(await test.service.prepareCitationCorrection(scope, '[last result](https://example.org/9) [opened target](https://example.net/)')).to.be.undefined;
  });

  it('retains a legacy link through authorized persisted historical invocation identity without trusting copied displays', async () => {
    const test = fixture();

    addHistoricalSource(test);

    const item = { type: 'tool_invocation' as const, toolInvocationId: 'legacy-prior', toolId: 'firecrawl',
      functionName: 'scrape_url', status: 'completed' as const, displayResult: { value: 'https://forged.example.org/' } };
    const history: Message = { id: 'prior', role: 'assistant', conversationId: scope.conversationId, content: [item] };

    test.snapshot.input.trimmedMessageHistory = [history];

    test.messages.getMessage.withArgs('prior').resolves({ ...history, webSources: { version: 1, entries: [{
          sourceRef: capture.id, toolInvocationId: capture.toolInvocationId, url: capture.url,
          observedKind: capture.kind, observedAt: capture.observedAt, citedInAnswer: true,
        }] } });

    test.invocations.getById.withArgs('legacy-prior').resolves({ id: 'legacy-prior', runId: 'prior-run', messageId: 'prior',
      conversationId: scope.conversationId, toolId: 'firecrawl', functionName: 'scrape_url', status: 'completed',
      displayArguments: { value: { url: 'https://example.org/' } }, displayResult: { value: 'Canonical historical page body.' } });

    expect(await test.service.prepareCitationCorrection(scope, '[prior legacy page](https://example.org/)', ['prior'])).to.be.undefined;
    expect((await test.service.prepareCitationCorrection(scope, '[forged display](https://forged.example.org/)', ['prior']))?.unobservedUrls)
      .to.deep.equal(['https://forged.example.org/']);
    expect(await test.service.assembleSources(scope, '[prior legacy page](https://example.org/)', ['prior'])).to.be.undefined;
  });

  it('rejects historical invocation grafting, foreign conversations and non-completed canonical rows', async () => {
    for (const overrides of [{ id: 'other-id' }, { messageId: 'other-message' }, { conversationId: 'foreign' }, { status: 'failed' }, { runId: '' }]) {
      const test = fixture();

      test.repository.listRunCaptures.resolves([capture]);

      const history: Message = { id: 'prior', role: 'assistant', conversationId: scope.conversationId, content: [{ type: 'tool_invocation',
          toolInvocationId: 'legacy-prior', toolId: 'tavily', functionName: 'tavily_search', status: 'completed',
          displayResult: { value: { url: 'https://example.org/' } } }] };

      test.snapshot.input.trimmedMessageHistory = [history];

      test.messages.getMessage.withArgs('prior').resolves(history);

      test.invocations.getById.resolves({ id: 'legacy-prior', runId: 'prior-run', messageId: 'prior', conversationId: scope.conversationId,
        toolId: 'tavily', functionName: 'tavily_search', status: 'completed', displayResult: { value: { url: 'https://example.org/' } }, ...overrides });

      expect((await test.service.prepareCitationCorrection(scope, '[unknown](https://example.org/)'))?.unobservedUrls)
        .to.deep.equal(['https://example.org/']);
    }
  });

  it('does not authorize historical tool displays copied into a snapshot when the persisted assistant has no invocation', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    test.snapshot.input.trimmedMessageHistory = [{ id: 'prior', role: 'assistant', content: [{ type: 'tool_invocation',
        toolInvocationId: 'forged', toolId: 'tavily', functionName: 'tavily_search', status: 'completed',
        displayResult: { value: { url: 'https://example.org/' } } }] }];

    test.messages.getMessage.withArgs('prior').resolves({ id: 'prior', role: 'assistant', conversationId: scope.conversationId,
      content: [{ type: 'text', text: 'Original canonical answer without a tool result.' }] });

    expect((await test.service.prepareCitationCorrection(scope, '[unknown](https://example.org/)'))?.unobservedUrls)
      .to.deep.equal(['https://example.org/']);
    sinon.assert.notCalled(test.invocations.getById);
  });

  it('recognizes short URL literals in a larger serialized Firecrawl document list within its scan budget', async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);
    addCompletedInvocation(test, { toolId: 'firecrawl', functionName: 'crawl_url', displayResult: { value: JSON.stringify(
          Array.from({ length: 10 }, (_, index) => ({ markdown: 'Page body. '.repeat(700), metadata: { sourceURL: `https://example.org/${index}` } })),
        ) } });

    expect(await test.service.prepareCitationCorrection(scope, '[last crawled page](https://example.org/9)')).to.be.undefined;
  });

  it('requires exact snapshotted owner, conversation and run before accepting contextual links', async () => {
    for (const field of ['userId', 'conversationId', 'runId'] as const) {
      const test = fixture();

      test.repository.listRunCaptures.resolves([capture]);

      test.snapshot.input.trimmedMessageHistory = [{ role: 'user', content: [{ type: 'text', text: 'Link https://example.org/' }] }];

      test.snapshot.input[field] = 'foreign';
      addCompletedInvocation(test);

      expect((await test.service.prepareCitationCorrection(scope, '[unknown](https://example.org/)'))?.unobservedUrls)
        .to.deep.equal(['https://example.org/']);
      sinon.assert.notCalled(test.invocations.getByRunId);
    }
  });

  it('fails closed for invented links after accepted empty searches or already-pruned checkpoint captures', async () => {
    const test = fixture();

    test.repository.hasAcceptedRetrieval.resolves(true);

    const correction = await test.service.prepareCitationCorrection(scope, '[Invented](https://unobserved.example.org/)');

    expect(correction?.unobservedUrls).to.deep.equal(['https://unobserved.example.org/']);
    expect(correction?.evidence).to.deep.equal([]);
    expect(await test.service.prepareCitationCorrection(scope, 'No source could be verified.')).to.be.undefined;
    sinon.assert.calledWith(test.repository.hasAcceptedRetrieval, scope);
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('validates invented citations against historical evidence even when no original URL is cited', async () => {
    const test = fixture();

    addHistoricalSource(test);

    const correction = await test.service.prepareCitationCorrection(scope, '[Invented](https://example.com/es/)', ['history']);

    expect(correction?.unobservedUrls).to.deep.equal(['https://example.com/es/']);
    expect(correction?.evidence.map(item => item.url)).to.deep.equal([capture.url]);
    expect(await test.service.assembleSources(scope, '[Invented](https://example.com/es/)', ['history'])).to.be.undefined;
    expect(await test.service.prepareCitationCorrection(scope, `[Recorded](${capture.url})`, ['history'])).to.be.undefined;
    expect(await test.service.prepareCitationCorrection(scope, 'I cannot verify a new translated source.', ['history'])).to.be.undefined;
    sinon.assert.notCalled(test.search.search);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it('keeps unavailable historical authority distinct from a conversation without managed evidence', async () => {
    const test = fixture();

    addHistoricalSource(test);

    test.repository.getCapture.resolves(null);

    const correction = await test.service.prepareCitationCorrection(scope, `[Unavailable](${capture.url})`, ['history']);

    expect(correction?.unobservedUrls).to.deep.equal([capture.url]);
    expect(correction?.evidence).to.deep.equal([]);
    expect(await test.service.prepareCitationCorrection(scope, 'The retained source is unavailable.', ['history'])).to.be.undefined;

    test.messages.getMessage.resolves({ conversationId: 'another-conversation', webSources: { entries: [{ url: capture.url }] } });

    expect(await test.service.prepareCitationCorrection(scope, `[Navigation](${capture.url})`, ['foreign'])).to.be.undefined;
  });

  it('bounds correction evidence and omits captures unavailable under the authorized scope', async () => {
    const test = fixture();
    const pages = Array.from({ length: 30 }, (_, index) => ({ ...capture, id: String(index), url: `https://example.com/${index}`, content: 'x'.repeat(5000) }));

    test.repository.listRunCaptures.resolves(pages.slice(1));

    test.repository.listEvidenceObservations.resolves(pages.map(page => ({ toolInvocationId: 'invocation', result: captureWindow(page) })));

    const correction = await test.service.prepareCitationCorrection(scope, '[unsupported](https://unobserved.example.com/)');

    expect(correction?.evidence).to.have.length(12);
    expect(new Set(correction?.evidence.map(item => item.sourceRef)).size).to.equal(12);
    expect(correction?.evidence.every(item => Array.from(item.content).length <= 2000)).to.equal(true);
    expect(correction?.evidence.reduce((total, item) => total + Array.from(item.content).length, 0)).to.equal(24000);
    expect(correction?.evidence.some(item => item.url === 'https://example.com/0')).to.equal(false);
  });

  it('keeps a shown publication header inside bounded evidence after a new nested inline image resource is normalized', async () => {
    const test = fixture();
    const lines = Array.from({ length: 177 }, (_, index) => `Line ${index + 1}`);
    const image = `data:image/svg+xml;base64,${'A'.repeat(9000)}`;

    lines[150] = `[![Check for updates. Verify currency and authenticity via CrossMark](${image} "Image title")](https://crossmark.example.org/check)`;
    lines[165] = 'Published: 22 October 2026';
    lines[167] = 'Version of record: 22 October 2026';
    lines[173] = '[Ordinary source](https://example.com/ordinary)';

    const document = { url: capture.url, content: lines.join('\n') };

    test.extraction.extract.resolves(document);

    const result = await test.service.open({ url: capture.url, startLine: 148, lineCount: 30 }, context) as Record<string, unknown>;
    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;
    const evidence = buildWebAnswerEvidence([saved], [{ toolInvocationId: 'invocation', result }], new Set([capture.url]));

    expect(evidence.some(entry => entry.content.includes('Published: 22 October 2026'))).to.equal(true);
    expect(saved.content).not.to.contain(image);
    expect(saved.content.split('\n')).to.have.length(lines.length);
    expect(saved.content.split('\n')[150]).to.equal('[![Check for updates. Verify currency and authenticity via CrossMark](<> "Image title")](https://crossmark.example.org/check)');
    expect(saved.links.some(link => link.url === 'https://example.com/ordinary')).to.equal(true);
    expect(document.content).to.equal(lines.join('\n'));
    expect(result).to.include({ startLine: 148, endLine: 177 });
  });

  it('does not normalize data-image Markdown in search snippets', async () => {
    const test = fixture();
    const content = 'Search text ![Alt](data:image/png;base64,AAAA)';

    test.search.search.resolves([{ url: capture.url, content }]);
    await test.service.search({ query: 'subject', topic: 'general', searchDepth: 'basic', maxResults: 1 }, context);

    expect(test.repository.accept.firstCall.args[3][0].content).to.equal(content);
  });

  it('retains existing capture and observation bytes without retroactive image normalization', async () => {
    const test = fixture();
    const content = `Heading\n![Old resource](data:image/png;base64,${'A'.repeat(9000)})\nPublished: 22 October 2026`;
    const retained = { ...capture, content };

    test.repository.getCapture.resolves(retained);

    const result = await test.service.open({ sourceRef: retained.id }, context) as Record<string, unknown>;

    expect(result.content).to.equal(captureWindow(retained).content);
    expect(retained.content).to.equal(content);
    expect(test.repository.recordCaptureRead.lastCall.args[3].content).to.equal(result.content);

    const evidence = buildWebAnswerEvidence([retained], [{ toolInvocationId: 'invocation', result }], new Set([retained.url]));

    expect(evidence.some(entry => entry.content.includes('Published: 22 October 2026'))).to.equal(false);
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.repository.accept);
  });

  it('normalizes new image resources before applying the unchanged canonical Unicode text bound', async () => {
    const test = fixture();
    const resource = `data:image/png;base64,${'A'.repeat(120000)}`;

    test.extraction.extract.resolves({ url: capture.url, content: `![Alt](${resource})\n${'🌍'.repeat(100001)}` });
    await test.service.open({ url: capture.url }, context);

    const saved = test.repository.accept.firstCall.args[3][0] as WebCapture;

    expect(saved.content.startsWith('![Alt](<>)\n')).to.equal(true);
    expect(Array.from(saved.content)).to.have.length(100000);
    expect(Array.from(saved.content).at(-1)).to.equal('🌍');
    expect(saved.contentTruncated).to.equal(true);
  });

  it("retains provider date estimates in immutable capture metadata and search results", async () => {
    const test = fixture();
    const providerReportedDate = "Tue, 20 Oct 2026 15:00:00 GMT";

    test.search.search.resolves([{ url: "https://example.com/", content: "Original snippet", providerReportedDate }]);

    const result = await test.service.search({ query: "news", topic: "news", searchDepth: "basic", maxResults: 1 }, context);
    const savedCapture = test.repository.accept.firstCall.args[3][0] as WebCapture;

    expect(savedCapture).to.include({ providerReportedDate, content: "Original snippet", kind: "search_result" });
    expect(result).to.have.nested.property("results[0].providerReportedDate", providerReportedDate);
    expect(result).to.have.nested.property("results[0].snippet", "Original snippet");
  });

  it("requires a snapshotted enabled policy, trusted Run identity and matching owner", async () => {
    const test = fixture();

    await rejects(test.service.search({ query: "query", topic: "general", searchDepth: "basic", maxResults: 5 }, { userId: "user" }), /web_requires_durable_run/);

    test.snapshot.input.webRetrievalPolicy = undefined;
    await rejects(test.service.open({ url: "https://example.com/" }, context), /web_disabled/);

    test.snapshot.input.webRetrievalPolicy = { enabled: true, firecrawlFallbackEnabled: false, retentionDays: 30 };
    await rejects(test.service.open({ url: "https://example.com/" }, { ...context, userId: "other" }), /web_scope_unavailable/);

    sinon.assert.notCalled(test.repository.reserve);
  });

  it("intersects a saved policy with the current emergency kill switch", async () => {
    const test = fixture();

    test.config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(false);
    await rejects(test.service.open({ url: "https://example.com/" }, context), /web_disabled/);

    sinon.assert.notCalled(test.extraction.extract);
  });

  for (const location of ['row', 'input'] as const) it(`rejects web admission when the snapshot ${location} belongs to another Run`, async () => {
    const test = fixture();

    if (location === 'row') test.snapshot.runId = 'other-run';
    else test.snapshot.input.runId = 'other-run';

    await rejects(test.service.open({ url: 'https://example.com/' }, context), /web_scope_unavailable/);

    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it("rechecks a revoked kill switch before fallback reservation", async () => {
    const test = fixture();

    test.extraction.extract.callsFake(async () => {
      test.config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(false);

      throw new WebRetrievalProviderError("web_extraction_failed", false, true);
    });

    await rejects(test.service.open({ url: "https://example.com/" }, context), /web_disabled/);

    sinon.assert.calledOnce(test.repository.reserve);
    sinon.assert.notCalled(test.fallback.extract);
  });

  it("rechecks revocation after reservation and after durable dispatch marking", async () => {
    for (const stage of ["reserve", "markDispatched"] as const) {
      const test = fixture();

      test.repository[stage].callsFake(async () => {
        test.config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(false);

        return stage === "reserve" ? { status: "reserved", claimVersion: 1 } : 2;
      });

      await rejects(test.service.open({ url: "https://example.com/" }, context), /web_disabled/);

      sinon.assert.notCalled(test.extraction.extract);
    }
  });

  it("does not return retained page content when revoked during local read attribution", async () => {
    const test = fixture();

    test.repository.recordCaptureRead.callsFake(async () => {
      test.config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(false);

      return true;
    });

    await rejects(test.service.open({ sourceRef: capture.id }, context), /web_disabled/);

    sinon.assert.notCalled(test.extraction.extract);
  });

  it("rechecks transient cancellation after either local database read", async () => {
    for (const stage of ["getCapture", "recordCaptureRead"] as const) {
      const test = fixture();
      const controller = new AbortController();

      test.repository[stage].callsFake(async () => {
        controller.abort();

        return stage === "getCapture" ? capture : true;
      });

      await rejects(test.service.open({ sourceRef: capture.id }, { ...context, abortSignal: controller.signal }));

      if (stage === "getCapture") sinon.assert.notCalled(test.repository.recordCaptureRead);

      sinon.assert.notCalled(test.repository.reserve);
      sinon.assert.notCalled(test.extraction.extract);
    }
  });

  it("replays an accepted result without a second provider call", async () => {
    const test = fixture();

    test.repository.reserve.resolves({ status: "accepted", result: { saved: true } });

    expect(await test.service.open({ url: "https://example.com/" }, context)).to.deep.equal({ saved: true });
    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.notCalled(test.repository.markDispatched);
  });

  it("does not dispatch when a cap or authority rejects admission", async () => {
    const test = fixture({ maxProviderCalls: 1 });

    test.repository.reserve.resolves({ status: "budget_exceeded" });
    await rejects(test.service.open({ url: "https://example.com/" }, context), /web_budget_exceeded/);

    sinon.assert.notCalled(test.extraction.extract);
    expect(test.repository.reserve.firstCall.args[0]).to.include({ maxProviderCalls: 1 });
  });

  it("rejects accepted replay when cancelled or disabled while reservation is pending", async () => {
    for (const revocation of ["cancel", "disable"] as const) {
      const test = fixture();
      const controller = new AbortController();

      test.repository.reserve.callsFake(async () => {
        if (revocation === "cancel") controller.abort();
        else test.config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(false);

        return { status: "accepted", result: { saved: true } };
      });

      await rejects(test.service.open({ url: "https://example.com/" }, { ...context, abortSignal: controller.signal }));

      sinon.assert.notCalled(test.extraction.extract);
      sinon.assert.notCalled(test.repository.markDispatched);
      sinon.assert.notCalled(test.repository.accept);
    }
  });

  it("requires a deployment estimate when a USD cap is enabled", async () => {
    const test = fixture({ maxEstimatedCostUsd: 0.1 });

    await rejects(test.service.open({ url: "https://example.com/" }, context), /web_cost_estimate_required/);

    sinon.assert.notCalled(test.repository.reserve);
  });

  it("accepts immutable evidence only after provider response and strips transient lease authority", async () => {
    const test = fixture();

    await test.service.search({ query: "query", topic: "general", searchDepth: "basic", maxResults: 5 }, context);

    sinon.assert.callOrder(test.repository.reserve, test.repository.markDispatched, test.search.search, test.repository.accept);

    const captures = test.repository.accept.firstCall.args[3] as WebCapture[];

    expect(captures[0]).to.include({ kind: "search_result", provider: "tavily", content: "Snippet" });
    expect(captures[0].scope).to.deep.equal(scope);
    expect(test.repository.reserve.firstCall.args[0].scope).to.include({ leaseOwnerId: "worker-generation" });
  });

  it("reserves exactly one fallback after a definite eligible extraction failure", async () => {
    const test = fixture();

    test.extraction.extract.rejects(new WebRetrievalProviderError("web_extraction_failed", false, true));

    test.repository.reserve.onSecondCall().resolves({ status: "reserved", claimVersion: 3 });

    test.repository.markDispatched.onSecondCall().resolves(4);

    const result = await test.service.open({ url: "https://example.com/" }, context);

    expect(result).to.include({ content: "Fallback page" });
    sinon.assert.calledOnce(test.fallback.extract);
    expect(test.repository.reserve.secondCall.args[0]).to.include({ provider: "firecrawl", attemptOrdinal: 2 });
    expect(test.repository.reserve.firstCall.args[0].requestHash).to.equal(test.repository.reserve.secondCall.args[0].requestHash);
    sinon.assert.calledWith(test.repository.fail, sinon.match.object, "invocation", 2, "failed", true);
  });

  it("preserves provider truncation in immutable captures and discovery snippets", async () => {
    const test = fixture();

    test.search.search.resolves([{ url: "https://example.com/", content: "Bounded snippet", contentTruncated: true }]);

    const result = await test.service.search({ query: "query", topic: "general", searchDepth: "basic", maxResults: 1 }, context) as { results: { snippetTruncated: boolean }[] };

    expect(result.results[0].snippetTruncated).to.equal(true);
    expect(test.repository.accept.firstCall.args[3][0].contentTruncated).to.equal(true);
  });

  it("recovers the gap between a known primary failure and fallback admission", async () => {
    const test = fixture();

    test.repository.reserve.onFirstCall().resolves({ status: "fallback_ready" });

    test.repository.reserve.onSecondCall().resolves({ status: "reserved", claimVersion: 3 });
    await test.service.open({ url: "https://example.com/" }, context);

    sinon.assert.notCalled(test.extraction.extract);
    sinon.assert.calledOnce(test.fallback.extract);
  });

  it("never falls back after uncertain transport, authentication or cancellation", async () => {
    for (const code of ["web_provider_timeout", "web_provider_http_401", "web_provider_invalid_response"]) {
      const test = fixture();

      test.extraction.extract.rejects(new WebRetrievalProviderError(code));
      await rejects(test.service.open({ url: "https://example.com/" }, context), new RegExp(code));

      sinon.assert.notCalled(test.fallback.extract);
      sinon.assert.calledWith(test.repository.fail, sinon.match.object, "invocation", 2, "outcome_unknown", false);
    }
  });

  it("does not accept a late provider response after cancellation", async () => {
    const test = fixture();
    const controller = new AbortController();

    test.extraction.extract.callsFake(async () => {
      controller.abort();

      return { url: "https://example.com/", content: "Late" };
    });
    await rejects(test.service.open({ url: "https://example.com/" }, { ...context, abortSignal: controller.signal }));

    sinon.assert.notCalled(test.repository.accept);
    sinon.assert.notCalled(test.fallback.extract);
  });

  it("pages and finds earlier immutable captures with durable local read attribution", async () => {
    const test = fixture();

    expect(await test.service.open({ sourceRef: capture.id, startLine: 2, lineCount: 1 }, context)).to.include({ content: "Second", sourceRef: capture.id });
    expect(await test.service.find(capture.id, "third", context)).to.deep.include({ matches: [{ line: 3, text: "Third" }] });
    sinon.assert.callCount(test.repository.recordCaptureRead, 4);
    sinon.assert.notCalled(test.repository.reserve);
    await rejects(test.service.followLink(capture.id, "link_99", context), /web_link_not_found/);

    sinon.assert.notCalled(test.extraction.extract);
  });

  it('marks partial reads and finds evidence beyond the shown window without another provider request', async () => {
    const test = fixture();
    const content = [...Array.from({ length: 80 }, () => 'Navigation'), 'map creates a new array'].join('\n');

    test.repository.getCapture.resolves({ ...capture, content });

    const first = await test.service.open({ sourceRef: capture.id }, context) as Record<string, unknown>;

    expect(first).to.include({ pageOpened: true, evidenceScope: 'shown_window_only', moreLinesAvailable: true });
    expect(first.content).not.to.include('map creates a new array');
    expect(await test.service.find(capture.id, 'map', context)).to.deep.include({
      sourceRef: capture.id, matches: [{ line: 81, text: 'map creates a new array' }],
    });

    const last = await test.service.open({ sourceRef: capture.id, startLine: 81 }, context) as Record<string, unknown>;

    expect(last).to.include({ content: 'map creates a new array', moreLinesAvailable: false });
    expect(last.citation).to.deep.equal(first.citation);
    sinon.assert.notCalled(test.repository.reserve);
    sinon.assert.notCalled(test.extraction.extract);
  });

  it("does not reload history without answer citations and retains uncited current sources", async () => {
    const test = fixture();

    test.repository.listRunCaptures.resolves([capture]);

    const sources = await test.service.assembleSources(scope, "An answer without links.", ["earlier", "another"]);

    expect(sources?.entries.map(entry => [entry.sourceRef, entry.citedInAnswer])).to.deep.equal([[capture.id, false]]);
    sinon.assert.notCalled(test.messages.getMessage);
    sinon.assert.notCalled(test.repository.getCapture);
  });

  it("assembles only observed current sources and exact cited sources in bounded authorized history", async () => {
    const test = fixture();
    const oldCapture = { ...capture, id: "old", toolInvocationId: "old-invocation", scope: { ...scope, runId: "old-run" }, url: "https://old.example.com/" };
    const otherCapture = { ...capture, id: "other", url: "https://unobserved.example.com/" };

    test.repository.listRunCaptures.resolves([capture]);

    test.repository.getCapture.withArgs(sinon.match.object, oldCapture.id).resolves(oldCapture);

    test.messages.getMessage.withArgs("earlier").resolves({ role: "assistant", content: [], conversationId: scope.conversationId, webSources: { version: 1, entries: [{ sourceRef: oldCapture.id, toolInvocationId: "old-invocation", url: oldCapture.url, observedKind: "extracted_page", observedAt: oldCapture.observedAt, citedInAnswer: true }] } } satisfies Message);

    test.messages.getMessage.withArgs("other-conversation").resolves({ role: "assistant", content: [], conversationId: "other", webSources: { version: 1, entries: [{ sourceRef: otherCapture.id, toolInvocationId: "other-invocation", url: otherCapture.url, observedKind: "extracted_page", observedAt: otherCapture.observedAt, citedInAnswer: true }] } } satisfies Message);

    const sources = await test.service.assembleSources(scope, `[Earlier](${oldCapture.url}) [Unobserved](${otherCapture.url})`, ["earlier", "other-conversation"]);

    expect(sources?.entries.map(entry => [entry.sourceRef, entry.citedInAnswer])).to.deep.equal([[capture.id, false], ["old", true]]);
    sinon.assert.notCalled(test.repository.listConversationCaptures);
  });
});
