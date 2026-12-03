import { createHash, randomUUID } from "node:crypto";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import type { MessageWebSources } from "../../../domain/models/messages/MessageWebSources.js";
import type { Message } from "../../../domain/models/messages/Message.js";
import { WebRetrievalProviderError } from "../../../domain/errors/WebRetrievalProviderError.js";
import { WebRetrievalError } from "../../../domain/errors/WebRetrievalError.js";
import type { ToolExecutionContext } from "../../../domain/models/tools/ToolExecutionContext.js";
import type { WebAuditVerifierConfiguration, WebCapture, WebProviderDocument, WebRetrievalPolicy, WebScope, WebSearchInput, WebSearchRequest } from "../../../domain/models/web/WebCapture.js";
import type { WebEvidenceObservation, WebRetrievalRepository } from "../../../domain/ports/repositories/web/WebRetrievalRepository.js";
import type { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import type { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import type { ToolInvocationRepository } from "../../../domain/ports/repositories/tools/ToolInvocationRepository.js";
import type { ToolInvocation } from "../../../domain/models/tools/ToolInvocation.js";
import type { WebSearchProvider, WebExtractionProvider } from "../../../domain/ports/services/WebRetrievalProvider.js";
import type { WebCitationCorrection, WebFinalCandidateReview, WebRetrievalService as WebRetrievalServicePort } from "../../../domain/ports/services/WebRetrievalService.js";
import { captureLinks, captureWindow, captureFindResult, normalizePublicWebUrl, normalizeWebCaptureContent, normalizeWebFaviconUrl, presentOpenedPage } from "../../../domain/services/web/retrieval/WebCapturePolicy.js";
import { createSearchDiscovery, presentSearchDiscovery } from "../../../domain/services/web/retrieval/WebSearchDiscovery.js";
import { extractCitedWebUrls, findUnobservedWebQuotes } from "../../../domain/services/web/evidence/WebCitationPolicy.js";
import { buildWebAnswerToolContext, collectUserReferenceUrls, type WebAnswerToolContext } from "../../../domain/services/web/evidence/WebAnswerContextPolicy.js";
import { buildWebAnswerEvidence } from "../../../domain/services/web/evidence/WebAnswerEvidencePolicy.js";
import { orderWebReadLinks, selectWebReadLink, selectWebReadStart } from "../../../domain/services/web/retrieval/WebReadFocusPolicy.js";
import { buildWebFinalCandidateContext } from "../../../domain/services/web/review/candidate/WebFinalCandidateContextPolicy.js";
import { parseWebSearchInput, readCanonicalWebSearchRequest } from "../../../domain/services/web/retrieval/WebSearchRequestPolicy.js";
import CoreTypes from "../../../infrastructure/di/types.js";

export interface WebOpenRequest {
  readonly url?: string;
  readonly sourceRef?: string;
  readonly startLine?: number;
  readonly lineCount?: number;
  readonly refresh?: boolean;
}


@injectable()
export class WebRetrievalService implements WebRetrievalServicePort {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.WebRetrievalRepository) private readonly repository: WebRetrievalRepository,
    @inject(CoreTypes.RunExecutionSnapshotRepository) private readonly snapshots: RunExecutionSnapshotRepository,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
    @inject(CoreTypes.WebSearchProvider) private readonly searchProvider: WebSearchProvider,
    @inject(CoreTypes.WebExtractionProvider) private readonly extractionProvider: WebExtractionProvider,
    @inject(CoreTypes.FirecrawlWebProvider) private readonly fallbackProvider: WebExtractionProvider,
    @inject(CoreTypes.ToolInvocationRepository) private readonly invocations: ToolInvocationRepository,
  ) {}

  snapshotPolicy(): WebRetrievalPolicy {
    const auditVerifier = this.config.getOptional<WebAuditVerifierConfiguration>("tools.web.auditVerifier");

    return {
      provider: "tavily",
      enabled: this.config.getOptionalBoolean("tools.capabilities.web.enabled") === true,
      firecrawlFallbackEnabled: this.config.getOptionalBoolean("tools.web.firecrawlFallbackEnabled") === true,
      maxProviderCalls: this.config.getOptionalNumber("tools.web.maxProviderCalls"),
      maxEstimatedCostUsd: this.config.getOptionalNumber("tools.web.maxEstimatedCostUsd"),
      retentionDays: this.config.getOptionalNumber("tools.web.retentionDays") ?? 30,
      ...(auditVerifier ? { auditVerifier: structuredClone(auditVerifier) } : {}),
      estimatedCosts: {
        tavilySearch: this.config.getOptionalNumber("tools.web.estimatedCosts.tavilySearch"),
        tavilyAdvancedSearch: this.config.getOptionalNumber("tools.web.estimatedCosts.tavilyAdvancedSearch"),
        tavilyExtract: this.config.getOptionalNumber("tools.web.estimatedCosts.tavilyExtract"),
        firecrawlExtract: this.config.getOptionalNumber("tools.web.estimatedCosts.firecrawlExtract"),
      },
    };
  }

  async search(request: WebSearchInput, context: ToolExecutionContext): Promise<unknown> {
    // Bind feedback and provider inputs to the same reservation fingerprint across awaits.
    const input = structuredClone(parseWebSearchInput(request));
    const execution = await this.execution(context);
    const canonicalRequest = await this.resolveSearchRequest(input, execution.scope, context.abortSignal);
    const estimatedCost = canonicalRequest.searchDepth === "advanced" ? execution.policy.estimatedCosts?.tavilyAdvancedSearch : execution.policy.estimatedCosts?.tavilySearch;

    const result = await this.paidOperation(execution, context, "web_search", canonicalRequest, { provider: "tavily", ordinal: 1, estimatedCost }, async () => {
      const documents = await this.searchProvider.search(canonicalRequest, context.abortSignal);
      const captures = documents.map(document => ({ ...this.capture(document, execution.scope, execution.invocationId, "tavily", "search_result", execution.policy),
        readFocus: Array.from(canonicalRequest.query).slice(0, 400).join('') }));

      return { captures, result: createSearchDiscovery(captures, canonicalRequest, execution.invocationId) };
    });

    return presentSearchDiscovery(result, canonicalRequest, execution.invocationId);
  }

  private async resolveSearchRequest(input: WebSearchInput, scope: WebScope, signal?: AbortSignal): Promise<WebSearchRequest> {
    if (!('basedOnInvocationId' in input)) return input;

    const recorded = await this.repository.getAcceptedSearchRequest(scope, input.basedOnInvocationId);

    signal?.throwIfAborted();

    const parent = readCanonicalWebSearchRequest(recorded);

    if (!parent) throw new WebRetrievalError('web_source_unavailable');

    return { ...structuredClone(parent), query: input.query };
  }

  async open(request: WebOpenRequest, context: ToolExecutionContext): Promise<unknown> {
    const execution = await this.execution(context);
    const previous = request.sourceRef ? await this.requireCapture(execution.scope, request.sourceRef, execution.invocationId, context.abortSignal) : undefined;

    if (previous?.kind === "extracted_page" && !request.refresh) {
      const result = this.openedWindow(previous, request);

      return this.recordShownRead(execution.scope, execution.invocationId, previous.id, result, context.abortSignal);
    }

    const url = normalizePublicWebUrl(previous?.url ?? request.url ?? "");

    return this.extractPage(execution, context, url, request, previous?.readFocus);
  }

  async find(sourceRef: string, text: string, context: ToolExecutionContext): Promise<unknown> {
    const execution = await this.execution(context);
    const capture = await this.requireCapture(execution.scope, sourceRef, execution.invocationId, context.abortSignal);

    const result = { sourceRef, url: capture.url, observedKind: capture.kind, ...captureFindResult(capture, text),
      captureTruncated: capture.contentTruncated === true, maxMatches: 20, maxReturnedCharacters: 12000,
      maxContextCharacters: 1000, contextLinesAfter: 2, untrustedContent: true };

    return this.recordShownRead(execution.scope, execution.invocationId, sourceRef, result, context.abortSignal);
  }

  async followLink(sourceRef: string, linkId: string, context: ToolExecutionContext): Promise<unknown> {
    const execution = await this.execution(context);
    const capture = await this.requireCapture(execution.scope, sourceRef, execution.invocationId, context.abortSignal);
    const link = capture.links.find(item => item.id === linkId);

    if (!link) throw new WebRetrievalError("web_link_not_found");

    return this.extractPage(execution, context, link.url, { sourceRef, linkId }, capture.readFocus);
  }

  async assembleSources(scope: WebScope, text: string, workingContextMessageIds: readonly string[] = []): Promise<MessageWebSources | undefined> {
    const { captures } = await this.authorizedAnswerEvidence(scope, text, workingContextMessageIds);
    const citedUrls = extractCitedWebUrls(text);

    if (!captures.length) return undefined;

    return { version: 1, entries: captures.map(capture => ({
        sourceRef: capture.id,
        toolInvocationId: capture.toolInvocationId,
        url: capture.url,
        title: capture.title,
        ...(capture.faviconUrl ? { faviconUrl: capture.faviconUrl } : {}),
        observedKind: capture.kind,
        observedAt: capture.observedAt,
        citedInAnswer: citedUrls.has(capture.url),
      })) };
  }

  private async authorizedAnswerEvidence(scope: WebScope, text: string, workingContextMessageIds: readonly string[], includeUncitedHistory = false): Promise<{ captures: WebCapture[]; hasManagedEvidence: boolean }> {
    const captures = new Map((await this.repository.listRunCaptures(scope)).map(capture => [capture.id, capture]));
    let hasManagedEvidence = captures.size > 0 || (includeUncitedHistory && await this.repository.hasAcceptedRetrieval(scope));
    const citedUrls = extractCitedWebUrls(text);
    const historicalMessageIds = includeUncitedHistory || citedUrls.size ? [...new Set(workingContextMessageIds)] : [];

    // History and source lists can be large; keep database work bounded to one read at a time.
    for (const messageId of historicalMessageIds) {
      const message = await this.historicalAnswerEvidence(scope, messageId, citedUrls, includeUncitedHistory);

      if (includeUncitedHistory && message.hasManagedEvidence) hasManagedEvidence = true;

      for (const capture of message.captures) captures.set(capture.id, capture);
    }

    return { captures: Array.from(captures.values()), hasManagedEvidence };
  }

  private async historicalAnswerEvidence(scope: WebScope, messageId: string, citedUrls: ReadonlySet<string>, includeUncited: boolean): Promise<{ captures: WebCapture[]; hasManagedEvidence: boolean }> {
    const message = await this.messages.getMessage(messageId);

    if (message?.conversationId !== scope.conversationId) return { captures: [], hasManagedEvidence: false };

    const entries = message.webSources?.entries ?? [];
    const captures: WebCapture[] = [];

    for (const entry of entries.filter(entry => includeUncited || citedUrls.has(entry.url))) {
      const capture = await this.repository.getCapture(scope, entry.sourceRef);

      if (capture?.url === entry.url && capture.toolInvocationId === entry.toolInvocationId) captures.push(capture);
    }

    return { captures, hasManagedEvidence: entries.length > 0 };
  }

  async prepareCitationCorrection(scope: WebScope, text: string, workingContextMessageIds: readonly string[] = [], userTexts: readonly string[] = [], reviewGrounding = false): Promise<WebCitationCorrection | undefined> {
    const { captures, hasManagedEvidence } = await this.authorizedAnswerEvidence(scope, text, workingContextMessageIds, true);

    if (!hasManagedEvidence) return undefined;

    const observedUrls = new Set(captures.map(capture => capture.url));
    const citedUrls = extractCitedWebUrls(text);

    if (!citedUrls.size) return undefined;

    const initialUnknownUrls = Array.from(citedUrls).filter(url => !observedUrls.has(url));
    const evidence = await this.answerObservations(scope, captures, citedUrls);
    const evidenceByUrl = new Map<string, string[]>();

    for (const entry of evidence) {
      evidenceByUrl.set(entry.url, [...(evidenceByUrl.get(entry.url) ?? []), entry.content]);
    }

    const initialUnknownQuotes = findUnobservedWebQuotes(text, userTexts, observedUrls, evidenceByUrl);
    const groundingReview = reviewGrounding && [...citedUrls].some(url => observedUrls.has(url));

    if (!initialUnknownUrls.length && !initialUnknownQuotes.length && !groundingReview) return undefined;

    const contextual = await this.contextualAnswerReferences(scope, citedUrls, initialUnknownQuotes.length > 0);
    const unobservedUrls = initialUnknownUrls.filter(url => !contextual.urls.has(url));

    for (const [url, passages] of contextual.quoteEvidence) {
      if (!observedUrls.has(url)) evidenceByUrl.set(url, passages);
    }

    const unobservedQuotes = initialUnknownQuotes.length
      ? findUnobservedWebQuotes(text, userTexts, new Set([...observedUrls, ...contextual.urls]), evidenceByUrl) : [];

    if (!unobservedUrls.length && !unobservedQuotes.length && !groundingReview) return undefined;

    const permittedUrls = Array.from(citedUrls).filter(url => contextual.urls.has(url)).slice(0, 20);

    return { unobservedUrls: unobservedUrls.slice(0, 20), unobservedQuotes: unobservedQuotes.slice(0, 20),
      managedUrls: Array.from(observedUrls),
      ...(groundingReview ? { groundingReview: true } : {}),
      ...(permittedUrls.length ? { permittedUrls } : {}),
      ...(contextual.toolContexts.length ? { additionalToolContext: contextual.toolContexts } : {}), evidence };
  }

  private async answerObservations(scope: WebScope, captures: readonly WebCapture[], citedUrls: ReadonlySet<string>): Promise<WebCitationCorrection['evidence']> {
    const { observations } = await this.answerObservationInputs(scope);

    return buildWebAnswerEvidence(captures, observations, citedUrls);
  }

  async prepareFinalCandidateReview(scope: WebScope, text: string, workingContextMessageIds: readonly string[] = []): Promise<WebFinalCandidateReview | undefined> {
    const { invocations, observations, auditVerifier } = await this.answerObservationInputs(scope);
    const current = invocations.filter(invocation => invocation.runId === scope.runId && invocation.status === 'completed'
      && ['web_search', 'web_open', 'web_find', 'web_follow_link'].includes(invocation.functionName));
    const currentIds = new Set(current.map(invocation => invocation.id));
    const currentObservations = observations.filter(observation => currentIds.has(observation.toolInvocationId));

    if (!currentObservations.length) {
      const accepted = await this.repository.hasAcceptedRetrieval(scope);
      const completedRead = current.some(invocation => {
        const value = invocation.displayResult?.value;

        return value !== null && typeof value === 'object' && 'sourceRef' in value;
      });

      if (accepted || completedRead) throw new WebRetrievalError('web_authority_unavailable');
    }

    const { captures } = await this.authorizedAnswerEvidence(scope, text, workingContextMessageIds, true);
    const citedUrls = extractCitedWebUrls(text);
    const citedManagedSource = captures.some(capture => citedUrls.has(capture.url));

    if (!currentObservations.length && !citedManagedSource) return undefined;

    const evidence = buildWebAnswerEvidence(captures, observations, citedUrls);

    if (!currentObservations.length && !evidence.some(passage => citedUrls.has(passage.url))) {
      throw new WebRetrievalError('web_authority_unavailable');
    }

    const contextual = await this.contextualAnswerReferences(scope, citedUrls, false);

    return { unobservedUrls: [], managedUrls: [...new Set(captures.map(capture => capture.url))],
      ...(auditVerifier ? { auditVerifier } : {}),
      evidence, continuationAllowed: currentObservations.length > 0,
      permittedUrls: [...citedUrls].filter(url => contextual.urls.has(url)), additionalToolContext: contextual.toolContexts,
      ...buildWebFinalCandidateContext(scope.runId, captures, invocations, observations) };
  }

  private async answerObservationInputs(scope: WebScope): Promise<{
    invocations: ToolInvocation[]; observations: WebEvidenceObservation[]; auditVerifier?: WebAuditVerifierConfiguration;
  }> {
    const snapshot = await this.snapshots.getByRunId(scope.runId);

    if (snapshot?.runId !== scope.runId || snapshot.input.runId !== scope.runId
      || snapshot.input.userId !== scope.userId || snapshot.input.conversationId !== scope.conversationId) return { invocations: [], observations: [] };

    const auditVerifier = structuredClone(snapshot.input.webRetrievalPolicy?.auditVerifier);
    const invocations = await this.authorizedContextInvocations(scope, snapshot.input.trimmedMessageHistory);
    const managed = invocations.filter(invocation => invocation.status === 'completed'
      && ['web_search', 'web_open', 'web_find', 'web_follow_link'].includes(invocation.functionName));
    const messageOrder = new Map(snapshot.input.trimmedMessageHistory.map((message, index) => [message.id, index]));
    const historical = managed.filter(invocation => invocation.runId !== scope.runId).sort((left, right) =>
      (messageOrder.get(left.messageId ?? '') ?? -1) - (messageOrder.get(right.messageId ?? '') ?? -1));

    const ordered = [...historical, ...managed.filter(invocation => invocation.runId === scope.runId)];
    const ids = ordered.slice(-128).map(invocation => invocation.id);
    const observations = await this.repository.listEvidenceObservations(scope, ids);

    return { invocations, observations, auditVerifier };
  }

  private async contextualAnswerReferences(scope: WebScope, citedUrls: ReadonlySet<string>, includeQuotes: boolean): Promise<WebAnswerToolContext & { quoteEvidence: Map<string, string[]> }> {
    const snapshot = await this.snapshots.getByRunId(scope.runId);

    if (snapshot?.runId !== scope.runId || snapshot.input.runId !== scope.runId
      || snapshot.input.userId !== scope.userId || snapshot.input.conversationId !== scope.conversationId) {
      return { urls: new Set(), toolTexts: [], toolContexts: [], quoteEvidence: new Map() };
    }

    const invocations = await this.authorizedContextInvocations(scope, snapshot.input.trimmedMessageHistory);
    const contextual = buildWebAnswerToolContext(invocations, citedUrls);
    const quoteEvidence = includeQuotes ? this.contextualQuotationEvidence(invocations, citedUrls, contextual.toolTexts) : new Map<string, string[]>();
    const trigger = await this.messages.getMessage(snapshot.input.triggerMessageId);
    const userMessages = snapshot.input.trimmedMessageHistory.filter(message => message.role === 'user').reverse();

    if (trigger?.role === 'user' && trigger.conversationId === scope.conversationId) userMessages.unshift(trigger);

    const userTexts = userMessages.flatMap(message => message.content.flatMap(item => item.type === 'text' ? [item.text] : []));

    for (const url of collectUserReferenceUrls(userTexts)) contextual.urls.add(url);

    return { ...contextual, quoteEvidence };
  }

  private contextualQuotationEvidence(invocations: readonly ToolInvocation[], citedUrls: ReadonlySet<string>, boundedTexts: readonly string[]): Map<string, string[]> {
    const evidence = new Map<string, string[]>();
    const permittedTexts = new Set(boundedTexts);

    for (const invocation of invocations.slice(0, 128)) {
      const context = buildWebAnswerToolContext([invocation], citedUrls);
      const texts = context.toolTexts.filter(text => permittedTexts.has(text));

      if (!texts.length) continue;

      for (const url of context.urls) {
        if (citedUrls.has(url)) evidence.set(url, [...(evidence.get(url) ?? []), ...texts]);
      }
    }

    return evidence;
  }

  private async authorizedContextInvocations(scope: WebScope, history: readonly Message[]): Promise<ToolInvocation[]> {
    const current = (await this.invocations.getByRunId(scope.runId)).filter(invocation =>
      invocation?.runId === scope.runId && invocation.conversationId === scope.conversationId);
    const canonical = new Map(current.map(invocation => [invocation.id, invocation]));
    const historicalIds = new Set(history.filter(message => message.role === 'assistant' && message.id
      && message.content.some(item => item.type === 'tool_invocation')).slice(-64).reverse().map(message => message.id!));
    const historicalMessages = await Promise.all(Array.from(historicalIds, id => this.messages.getMessage(id)));
    const references = new Map<string, string>();

    for (const message of historicalMessages) {
      if (message?.role !== 'assistant' || message.conversationId !== scope.conversationId || !message.id) continue;

      const invocationItems = message.content.filter(item => item.type === 'tool_invocation'
        && typeof item.toolInvocationId === 'string' && !canonical.has(item.toolInvocationId));

      for (const item of invocationItems.slice(-(256 - references.size))) {
        if (item.type === 'tool_invocation' && typeof item.toolInvocationId === 'string') references.set(item.toolInvocationId, message.id);
      }

      if (references.size >= 256) break;
    }

    for (const [id, messageId] of references) {
      const invocation = await this.invocations.getById(id);

      if (invocation?.id === id && invocation.conversationId === scope.conversationId && invocation.messageId === messageId && invocation.runId) {
        canonical.set(id, invocation);
      }
    }

    return Array.from(canonical.values());
  }

  private async execution(context: ToolExecutionContext) {
    context.abortSignal?.throwIfAborted();

    const invocationId = context.invocation?.toolInvocationId;

    if (!context.runId || !context.conversation?.id || !invocationId) throw new WebRetrievalError("web_requires_durable_run");

    const snapshot = await this.snapshots.getByRunId(context.runId);
    const policy = snapshot?.input.webRetrievalPolicy;

    if (!snapshot || !policy?.enabled || !this.snapshotPolicy().enabled) throw new WebRetrievalError("web_disabled");

    if (snapshot.runId !== context.runId || snapshot.input.runId !== context.runId
      || snapshot.input.userId !== context.userId || snapshot.input.conversationId !== context.conversation.id) {
      throw new WebRetrievalError("web_scope_unavailable");
    }

    return { scope: { userId: context.userId, conversationId: context.conversation.id, runId: context.runId, leaseOwnerId: context.leaseOwnerId }, invocationId, policy };
  }

  private async extractPage(
    execution: Awaited<ReturnType<WebRetrievalService["execution"]>>,
    context: ToolExecutionContext,
    url: string,
    request: Readonly<Record<string, unknown>> | WebOpenRequest,
    readFocus?: string,
  ): Promise<unknown> {
    const normalizedRequest = { ...request, url };
    const extract = async (provider: WebExtractionProvider, name: WebCapture["provider"], ordinal: 1 | 2, estimatedCost?: number) =>
      presentOpenedPage(await this.paidOperation(execution, context, "web_open", normalizedRequest, { provider: name, ordinal, estimatedCost }, async () => {
        const document = await provider.extract(url, context.abortSignal);

        if (normalizePublicWebUrl(document.url) !== url) {
          throw new WebRetrievalProviderError("web_provider_url_mismatch");
        }

        const capture = { ...this.capture(document, execution.scope, execution.invocationId, name, "extracted_page", execution.policy),
          ...(readFocus ? { readFocus } : {}) };

        return { captures: [capture], result: this.openedWindow(capture, request) };
      }));

    try {
      return await extract(this.extractionProvider, "tavily", 1, execution.policy.estimatedCosts?.tavilyExtract);
    } catch (error) {
      const fallbackEnabled = execution.policy.firecrawlFallbackEnabled && this.snapshotPolicy().firecrawlFallbackEnabled;

      if (!fallbackEnabled || context.abortSignal?.aborted || !(error instanceof WebRetrievalProviderError) || !error.fallbackEligible) throw error;

      return extract(this.fallbackProvider, "firecrawl", 2, execution.policy.estimatedCosts?.firecrawlExtract);
    }
  }

  private openedWindow(capture: WebCapture, request: Readonly<Record<string, unknown>> | WebOpenRequest): unknown {
    const lineCount = "lineCount" in request ? request.lineCount as number | undefined : undefined;
    const explicitStart = "startLine" in request ? request.startLine as number | undefined : undefined;
    const startLine = explicitStart ?? selectWebReadStart(capture.content, capture.readFocus, lineCount);
    const window = captureWindow(capture, startLine, lineCount);
    const links = orderWebReadLinks(window.links, capture.readFocus);
    const related = selectWebReadLink(links, capture.url, capture.readFocus);

    return presentOpenedPage({ ...window, links,
      ...(related ? { suggestedRelatedAction: { tool: 'web_follow_link',
          arguments: { sourceRef: capture.id, linkId: related.id } } } : {}),
    });
  }

  private async paidOperation(
    execution: Awaited<ReturnType<WebRetrievalService["execution"]>>,
    context: ToolExecutionContext,
    operation: string,
    request: unknown,
    attempt: { provider: WebCapture["provider"]; ordinal: 1 | 2; estimatedCost?: number },
    work: () => Promise<{ captures: WebCapture[]; result: unknown }>,
  ): Promise<unknown> {
    this.requireCurrentAdmission(execution.policy, attempt.ordinal);

    if (execution.policy.maxEstimatedCostUsd !== undefined && attempt.estimatedCost === undefined) {
      throw new WebRetrievalError("web_cost_estimate_required");
    }

    const reservation = await this.repository.reserve({
      scope: execution.scope,
      toolInvocationId: execution.invocationId,
      operation,
      requestHash: createHash("sha256").update(JSON.stringify(request)).digest("hex"),
      canonicalSearchRequest: searchReservationRequest(operation, request),
      attemptOrdinal: attempt.ordinal,
      provider: attempt.provider,
      estimatedCostUsd: attempt.estimatedCost,
      maxProviderCalls: execution.policy.maxProviderCalls,
      maxEstimatedCostUsd: execution.policy.maxEstimatedCostUsd,
    });

    context.abortSignal?.throwIfAborted();

    this.requireCurrentAdmission(execution.policy, attempt.ordinal);

    if (reservation.status === "accepted") return reservation.result;

    if (reservation.status === "fallback_ready") throw new WebRetrievalProviderError("web_extraction_failed", false, true);

    if (reservation.status !== "reserved" || reservation.claimVersion === undefined) {
      throw new WebRetrievalError(reservation.status === "budget_exceeded" ? "web_budget_exceeded" : "web_unavailable");
    }

    context.abortSignal?.throwIfAborted();

    this.requireCurrentAdmission(execution.policy, attempt.ordinal);

    const version = await this.repository.markDispatched(execution.scope, execution.invocationId, reservation.claimVersion);

    if (version === null) throw new WebRetrievalError("web_authority_unavailable");

    try {
      this.requireCurrentAdmission(execution.policy, attempt.ordinal);

      const { captures, result } = await work();

      context.abortSignal?.throwIfAborted();

      if (!await this.repository.accept(execution.scope, execution.invocationId, version, captures, result)) {
        throw new WebRetrievalError("web_result_not_accepted");
      }

      return result;
    } catch (error) {
      const eligible = !context.abortSignal?.aborted && error instanceof WebRetrievalProviderError && error.fallbackEligible;

      await this.repository.fail(execution.scope, execution.invocationId, version, eligible ? "failed" : "outcome_unknown", eligible);

      throw error;
    }
  }

  private capture(document: WebProviderDocument, scope: WebScope, invocationId: string, provider: WebCapture["provider"], kind: WebCapture["kind"], policy: WebRetrievalPolicy): WebCapture {
    const now = new Date();
    const text = document.content.replace(/\r\n?/g, "\n");
    const characters = Array.from(kind === "extracted_page" ? normalizeWebCaptureContent(text) : text);
    const content = characters.slice(0, 100000).join("");
    const faviconUrl = normalizeWebFaviconUrl(document.faviconUrl, document.url);

    return {
      id: randomUUID(),
      scope: { userId: scope.userId, conversationId: scope.conversationId, runId: scope.runId },
      toolInvocationId: invocationId,
      provider,
      kind,
      url: normalizePublicWebUrl(document.url),
      title: document.title ? Array.from(document.title).slice(0, 300).join("") : undefined,
      ...(faviconUrl ? { faviconUrl } : {}),
      observedAt: now.toISOString(),
      ...(document.providerReportedDate ? { providerReportedDate: document.providerReportedDate } : {}),
      content,
      contentTruncated: document.contentTruncated === true || characters.length > 100000,
      links: captureLinks(content, document.url),
      expiresAt: new Date(now.getTime() + policy.retentionDays * 86400000).toISOString(),
    };
  }

  private async requireCapture(scope: WebScope, id: string, invocationId: string, signal?: AbortSignal): Promise<WebCapture> {
    const capture = await this.repository.getCapture(scope, id);

    signal?.throwIfAborted();

    if (!capture) throw new WebRetrievalError("web_source_unavailable");

    if (!await this.repository.recordCaptureRead(scope, invocationId, id)) throw new WebRetrievalError("web_authority_unavailable");

    signal?.throwIfAborted();

    if (!this.snapshotPolicy().enabled) throw new WebRetrievalError("web_disabled");

    return capture;
  }

  private async recordShownRead(scope: WebScope, invocationId: string, sourceRef: string, result: unknown, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();

    if (!await this.repository.recordCaptureRead(scope, invocationId, sourceRef, result)) throw new WebRetrievalError("web_authority_unavailable");

    signal?.throwIfAborted();

    if (!this.snapshotPolicy().enabled) throw new WebRetrievalError("web_disabled");

    return result;
  }

  private requireCurrentAdmission(policy: WebRetrievalPolicy, ordinal: 1 | 2): void {
    const current = this.snapshotPolicy();

    if (!policy.enabled || !current.enabled || (ordinal === 2 && (!policy.firecrawlFallbackEnabled || !current.firecrawlFallbackEnabled))) {
      throw new WebRetrievalError("web_disabled");
    }
  }
}

function searchReservationRequest(operation: string, request: unknown): WebSearchRequest | undefined {
  if (operation !== 'web_search') return undefined;

  const canonical = readCanonicalWebSearchRequest(request);

  if (!canonical) throw new WebRetrievalError('web_unavailable');

  return canonical;
}
