import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { extractCitedWebUrls, webAnswerWordCounts } from '../../../../../build/src/core/domain/services/web/evidence/WebCitationPolicy.js';
import { captureWindow, findInCapture, normalizePublicWebUrl } from '../../../../../build/src/core/domain/services/web/retrieval/WebCapturePolicy.js';
import { parseWebSearchInput, readCanonicalWebSearchRequest } from '../../../../../build/src/core/domain/services/web/retrieval/WebSearchRequestPolicy.js';

export interface QualityScenario {
  id: string;
  requiredTools: readonly string[];
  forbiddenTools?: readonly string[];
  requiredLanguage?: string;
  requiredOpenedHost?: string;
  allowedOpenedUrl?: string;
  fallback?: boolean;
  /** Test-only qualification gates; scenario IDs retain their existing requirements. */
  requiresClaimReview?: boolean;
  freshNews?: boolean;
  requireSubstantiveMap?: boolean;
  requiredRecovery?: { startUrl: string; targetUrl: string };
  requiredFindRecovery?: string;
  maxWhitespaceWords?: number;
}

export interface QualityEvidence {
  scope?: Record<string, unknown>;
  invocations: Record<string, unknown>[];
  attempts: Record<string, unknown>[];
  operations: Record<string, unknown>[];
  captures: unknown[];
  reads?: Record<string, unknown>[];
}

/** Independently reviewed claim correspondence; exact quotes are independently checked below. */
export interface QualityReview {
  publication?: { sourceRef: string; dateText: string; quote: string };
  /** Exact final text independently reviewed for material claim support, not a model-generated witness. */
  reviewedAnswer?: string;
  claims: { sourceRef: string; quote: string; answerExcerpt: string }[];
  /**
   * Original German-task completion is independently judged, not inferred from tool names or words.
   * A substantive claim must explain map's new-array result and function-per-element transformation;
   * language, navigation and callback-argument facts alone do not complete that task. The selected
   * claim still passes the exact answer/excerpt and actually shown quotation checks below.
   */
  completion?: { kind: 'substantive'; claimIndex: number } | { kind: 'limitation' };
  failures?: string[];
}

interface AnswerEvidence {
  runId: unknown;
  text: string;
  citedUrls: Set<string>;
  sourceEntries: Record<string, unknown>[];
  captures: Record<string, unknown>[];
  opened: Record<string, unknown>[];
}

export function validateScenarioEvidence(scenario: QualityScenario, result: unknown, evidence: QualityEvidence, errors: string[], dates?: { startDate: string; endDate: string }, review?: QualityReview): void {
  validateOperations(scenario, evidence, errors);

  const saved = record(result);

  if (!saved.message || (typeof saved.status === 'string' && saved.status !== 'completed')) {
    errors.push('No completed saved answer; answer quality and citations remain unqualified');

    return;
  }

  const answer = readAnswerEvidence(result, evidence, errors);

  validateAnswerWordLimit(scenario.maxWhitespaceWords, answer.text, errors);

  if (scenario.allowedOpenedUrl !== undefined) validateOpenedUrlScope(scenario.allowedOpenedUrl, answer, evidence, errors);

  validateCitations(result, answer, errors);
  validateCoverage(scenario.id, answer, errors);

  if (scenario.requiredLanguage && !allSearchesPreserveLanguage(evidence, scenario.requiredLanguage)) {
    errors.push(`Every completed search must have accepted execution evidence and strict ${scenario.requiredLanguage} language filtering`);
  }

  if (scenario.requiredOpenedHost && !answer.opened.some(capture => answer.citedUrls.has(normalizedUrl(capture.url))
    && new URL(String(capture.url)).hostname === scenario.requiredOpenedHost)) {
    errors.push(`No opened and cited page from ${scenario.requiredOpenedHost}`);
  }

  for (const failure of review?.failures ?? []) errors.push(`Recorded independent review failure: ${failure}`);

  if (['locale-spanish', 'spanish-snippets-only'].includes(scenario.id)) validateSpanishSearch(evidence, errors);

  if (scenario.id === 'fresh-news' || scenario.freshNews) validateNews(evidence, answer, dates, review, errors);

  if (['locale-german', 'locale-german-find', 'anthropic'].includes(scenario.id)
    || scenario.requiresClaimReview || scenario.freshNews || scenario.requireSubstantiveMap || scenario.requiredRecovery || scenario.requiredFindRecovery) {
    validateClaimReview(scenario.id, answer, evidence, review, errors);
  }

  if (scenario.id === 'locale-german' || scenario.requireSubstantiveMap) validateGermanCompletion(review, errors, scenario.id);

  if (scenario.requiredRecovery) validateRecovery(scenario.requiredRecovery, answer, evidence, review, errors);

  if (scenario.requiredFindRecovery !== undefined) validateFindRecovery(scenario.requiredFindRecovery, answer, evidence, review, errors);

  if (scenario.id === 'anthropic') validateIanaRfcNumbers(answer, evidence, errors);
}

function validateAnswerWordLimit(maximum: number | undefined, text: string, errors: string[]): void {
  if (maximum === undefined) return;

  if (!Number.isSafeInteger(maximum) || maximum <= 0) {
    errors.push('Invalid scenario maximum whitespace word count');

    return;
  }

  const { whitespaceWords } = webAnswerWordCounts(text);

  if (whitespaceWords > maximum) errors.push(`Answer exceeds scenario maximum of ${maximum} whitespace words: ${whitespaceWords}`);
}

function validateOpenedUrlScope(allowedOpenedUrl: string, answer: AnswerEvidence, evidence: QualityEvidence, errors: string[]): void {
  const allowed = normalizedUrl(allowedOpenedUrl);

  if (!allowed) {
    errors.push('Invalid allowed opened URL for this scenario');

    return;
  }

  for (const capture of answer.opened) {
    if (normalizedUrl(capture.url) !== allowed) errors.push(`Opened capture outside allowed URL: ${capture.id}`);
  }

  for (const invocation of evidence.invocations.filter(row => row.functionName === 'web_open')) {
    const target = openedTarget(record(parseRecord(invocation.displayArguments).value), answer.captures);

    if (!target) errors.push(`Cannot verify web_open target within allowed URL: ${invocation.id}`);
    else if (target !== allowed) errors.push(`web_open target outside allowed URL: ${invocation.id}`);
  }
}

function openedTarget(args: Record<string, unknown>, captures: readonly Record<string, unknown>[]): string {
  const hasUrl = args.url !== undefined;
  const hasSourceRef = args.sourceRef !== undefined;

  if (hasUrl === hasSourceRef) return '';

  if (hasUrl) return typeof args.url === 'string' ? normalizedUrl(args.url) : '';

  if (typeof args.sourceRef !== 'string') return '';

  const urls = new Set(captures.filter(capture => capture.id === args.sourceRef).map(capture => normalizedUrl(capture.url)));

  return urls.size === 1 ? [...urls][0] : '';
}

function validateOperations(scenario: QualityScenario, evidence: QualityEvidence, errors: string[]): void {
  validateSearchRefinements(evidence, errors);

  if (scenario.id.endsWith('-snippets-only')
    && evidence.invocations.filter(row => row.functionName === 'web_search').length > 1) {
    errors.push('Snippet-only scenario exceeded the requested single search');
  }

  for (const name of scenario.forbiddenTools ?? []) {
    if (evidence.invocations.some(row => row.functionName === name)) errors.push(`Unexpected ${name} invocation for this scenario`);
  }

  for (const name of scenario.requiredTools) {
    const completed = evidence.invocations.filter(row => row.functionName === name && row.status === 'completed');

    if (!completed.length) errors.push(`Missing completed ${name}`);
    else if (!completed.some(row => executedTool(row, evidence))) errors.push(`Missing execution evidence for completed ${name}`);
  }

  if (scenario.fallback && !evidence.attempts.some(row => row.provider === 'firecrawl' && row.status === 'accepted'
    && evidence.invocations.some(invocation => invocation.id === row.toolInvocationId && invocation.functionName === 'web_open'
      && invocation.status === 'completed' && acceptedOperation(invocation, evidence)))) {
    errors.push('No accepted real Firecrawl fallback attempt for a completed web_open');
  }
}

function validateSearchRefinements(evidence: QualityEvidence, errors: string[]): void {
  for (const invocation of evidence.invocations.filter(row => row.functionName === 'web_search' && row.status === 'completed')) {
    if (Object.hasOwn(record(parseRecord(invocation.displayArguments).value), 'basedOnInvocationId')
      && !effectiveSearchArguments(invocation, evidence)) errors.push('Parent-bound search lacks matching scoped canonical execution evidence');
  }
}

/** Legacy independent searches retain their original receipt contract; only explicit refinements opt into canonical evidence. */
function effectiveSearchArguments(invocation: Record<string, unknown>, evidence: QualityEvidence): Record<string, unknown> | undefined {
  if (!acceptedOperation(invocation, evidence)) return undefined;

  const args = record(parseRecord(invocation.displayArguments).value);

  if (!Object.hasOwn(args, 'basedOnInvocationId')) return args;

  try {
    const input = parseWebSearchInput(args);

    return 'basedOnInvocationId' in input ? refinedSearchArguments(invocation, input, evidence) : undefined;
  } catch { return undefined; }
}

function refinedSearchArguments(invocation: Record<string, unknown>, input: { query: string; basedOnInvocationId: string },
  evidence: QualityEvidence): Record<string, unknown> | undefined {
  const index = invocationIndex(invocation.id, evidence);
  const parentIndex = invocationIndex(input.basedOnInvocationId, evidence);

  if (parentIndex < 0 || parentIndex >= index) return undefined;

  const current = canonicalSearchArguments(invocation, evidence);
  const parent = canonicalSearchArguments(evidence.invocations[parentIndex], evidence);

  if (!current || !parent || current.query !== input.query) return undefined;

  const { query: _currentQuery, ...settings } = current;
  const { query: _parentQuery, ...parentSettings } = parent;

  return isDeepStrictEqual(settings, parentSettings) ? { ...current } : undefined;
}

function canonicalSearchArguments(invocation: Record<string, unknown>, evidence: QualityEvidence) {
  if (invocation.functionName !== 'web_search' || invocation.status !== 'completed') return undefined;

  const operations = evidence.operations.filter(operation => operation.status === 'accepted' && operation.operation === 'web_search'
    && operation.toolInvocationId === invocation.id);

  if (operations.length !== 1 || !matchingSearchScope(operations[0], record(evidence.scope))) return undefined;

  const request = fingerprintedSearchRequest(operations[0]);
  const args = record(parseRecord(invocation.displayArguments).value);

  return request && typeof args.query === 'string' && request.query === args.query.trim() ? request : undefined;
}

function matchingSearchScope(operation: Record<string, unknown>, scope: Record<string, unknown>): boolean {
  return ['runId', 'userId', 'conversationId'].every(key => typeof scope[key] === 'string'
    && String(scope[key]).trim().length > 0 && operation[key] === scope[key]);
}

function fingerprintedSearchRequest(operation: Record<string, unknown>) {
  const encoded = operation.canonicalSearchRequest;

  if (typeof encoded !== 'string' || encoded.length > 12_000
    || createHash('sha256').update(encoded).digest('hex') !== operation.requestHash) return undefined;

  try {
    const request = readCanonicalWebSearchRequest(JSON.parse(encoded));

    return request && JSON.stringify(request) === encoded ? request : undefined;
  } catch { return undefined; }
}

function acceptedOperation(invocation: Record<string, unknown>, evidence: QualityEvidence): boolean {
  // Following a recorded link delegates to the same paid extraction operation.
  const operationName = invocation.functionName === 'web_follow_link' ? 'web_open' : invocation.functionName;

  return typeof invocation.id === 'string' && evidence.operations.some(operation => operation.status === 'accepted'
    && operation.operation === operationName && operation.toolInvocationId === invocation.id);
}

function executedTool(invocation: Record<string, unknown>, evidence: QualityEvidence): boolean {
  if (acceptedOperation(invocation, evidence)) return true;

  if (!['web_open', 'web_find'].includes(String(invocation.functionName))) return false;

  const result = record(parseRecord(invocation.displayResult).value);

  return typeof invocation.id === 'string' && typeof result.sourceRef === 'string'
    && evidence.captures.map(record).some(capture => capture.id === result.sourceRef);
}

function readAnswerEvidence(result: unknown, evidence: QualityEvidence, errors: string[]): AnswerEvidence {
  const message = record(record(result).message);
  const content = Array.isArray(message.content) ? message.content : [];
  const textItems = content.map(record).filter(item => item.type === 'text');

  if (textItems.some(item => typeof item.text !== 'string')) errors.push('Saved answer contains invalid text content');

  const text = textItems.flatMap(item => typeof item.text === 'string' ? [item.text] : []).join('\n');
  const captures = evidence.captures.map(record).filter(capture => {
    const scope = record(capture.scope);
    const invocation = evidence.invocations.find(row => row.id === capture.toolInvocationId && row.status === 'completed');
    const authorized = typeof capture.id === 'string' && typeof capture.observedAt === 'string'
      && typeof scope.runId === 'string' && typeof scope.conversationId === 'string'
      && scope.runId === record(result).runId && scope.conversationId === message.conversationId
      && (!evidence.scope || scope.userId === evidence.scope.userId)
      && invocation !== undefined && acceptedOperation(invocation, evidence) && captureReturned(capture, evidence);

    if (!authorized) errors.push(`Capture lacks accepted invocation or answer scope: ${capture.id}`);

    return authorized;
  });

  const entries = record(message.webSources).entries;

  return { runId: record(result).runId, text, citedUrls: extractCitedWebUrls(text),
    sourceEntries: Array.isArray(entries) ? entries.map(record) : [], captures,
    opened: captures.filter(capture => capture.kind === 'extracted_page') };
}

function captureReturned(capture: Record<string, unknown>, evidence: QualityEvidence): boolean {
  return evidence.operations.some(operation => operation.toolInvocationId === capture.toolInvocationId && operation.status === 'accepted'
    && returnedWindows(parseRecord(operation.result)).some(window => window.sourceRef === capture.id
      && normalizedUrl(window.url) === normalizedUrl(capture.url) && window.observedKind === capture.kind));
}

function validateCitations(result: unknown, answer: AnswerEvidence, errors: string[]): void {
  const sources = record(record(record(result).message).webSources);
  const entries = Array.isArray(sources.entries) ? sources.entries.map(record) : [];

  if (sources.version !== 1) errors.push('Missing or invalid webSources version');

  if (!answer.citedUrls.size) errors.push('Answer has no web citation');

  for (const url of answer.citedUrls) {
    const observed = answer.captures.filter(capture => normalizedUrl(capture.url) === url);

    if (!observed.length) errors.push(`Answer links an unobserved URL: ${url}`);

    if (!entries.some(source => normalizedUrl(source.url) === url && source.citedInAnswer === true
      && observed.some(capture => matchesSource(source, capture)))) errors.push(`Citation lacks matching recorded cited-source metadata: ${url}`);
  }

  for (const source of entries) {
    if (!answer.captures.some(capture => matchesSource(source, capture))) errors.push(`Source metadata lacks matching authorized capture: ${source.sourceRef}`);
    if (source.citedInAnswer !== answer.citedUrls.has(normalizedUrl(source.url))) errors.push(`Incorrect citedInAnswer flag: ${source.sourceRef}`);
  }
}

function matchesSource(source: Record<string, unknown>, capture: Record<string, unknown>): boolean {
  return source.sourceRef === capture.id && source.toolInvocationId === capture.toolInvocationId
    && normalizedUrl(source.url) === normalizedUrl(capture.url) && source.observedKind === capture.kind
    && source.observedAt === capture.observedAt;
}

function validateCoverage(id: string, answer: AnswerEvidence, errors: string[]): void {
  const citedOpened = answer.opened.filter(capture => answer.citedUrls.has(normalizedUrl(capture.url)));

  if (id === 'search-open-english' && !citedOpened.length) errors.push('No opened page cited after English search');

  if (id.endsWith('-snippets-only') && answer.opened.length) errors.push('Snippet-only scenario unexpectedly contains opened-page evidence');

  if (id === 'conflicting-definitions' && new Set(citedOpened.map(capture => new URL(String(capture.url)).hostname)).size < 2) {
    errors.push('Fewer than two independent opened source domains cited');
  }

  if (id.startsWith('locale-spanish') && !citedOpened.some(capture => {
    const url = new URL(String(capture.url));

    return url.hostname === 'developer.mozilla.org' && url.pathname.startsWith('/es/');
  })) errors.push('No Spanish MDN page opened and cited; answer language and claim support require separate review');
}

function validateSpanishSearch(evidence: QualityEvidence, errors: string[]): void {
  if (!allSearchesPreserveLanguage(evidence, 'es')) errors.push('Every completed Spanish search must have accepted execution evidence and strict language filtering');
}

function allSearchesPreserveLanguage(evidence: QualityEvidence, language: string): boolean {
  const searches = evidence.invocations.filter(row => row.functionName === 'web_search' && row.status === 'completed');

  return searches.length > 0 && searches.every(row => {
    const args = effectiveSearchArguments(row, evidence);

    return args?.language === language && args.filterByLanguage === true;
  });
}

function validateNews(evidence: QualityEvidence, answer: AnswerEvidence, dates: { startDate: string; endDate: string } | undefined, review: QualityReview | undefined, errors: string[]): void {
  const searched = dates !== undefined && evidence.invocations.some(row => {
    if (row.functionName !== 'web_search' || row.status !== 'completed' || !acceptedOperation(row, evidence)) return false;

    const args = effectiveSearchArguments(row, evidence);

    return args?.topic === 'news' && args.startDate === dates.startDate && args.endDate === dates.endDate && args.filterByPublishedDate === true;
  });

  if (!searched) errors.push('No successful news search with the requested date interval');

  if (!answer.opened.length) errors.push('No news page opened to verify its publication date');

  if (!review?.publication || !review.claims.length) {
    errors.push('Fresh-news qualification requires reviewed publication-date and claim-support evidence; abstention does not qualify fresh retrieval');

    return;
  }

  validatePublication(review.publication, dates?.startDate, answer, evidence, errors);

  if (!review.claims.some(claim => claim.sourceRef === review.publication?.sourceRef)) errors.push('No reviewed claim from the article with the verified publication date');

  validateReviewedClaims(review, answer, evidence, errors);
}

function validateClaimReview(id: string, answer: AnswerEvidence, evidence: QualityEvidence, review: QualityReview | undefined, errors: string[]): void {
  if (!review?.claims.length || typeof review.reviewedAnswer !== 'string') {
    errors.push(`${id} qualification requires independent claim-support review bound to the exact final answer`);

    return;
  }

  if (review.reviewedAnswer !== answer.text) errors.push('Reviewed answer does not match the exact final answer');

  validateReviewedClaims(review, answer, evidence, errors);
}

function validateReviewedClaims(review: QualityReview, answer: AnswerEvidence, evidence: QualityEvidence, errors: string[]): void {
  for (const claim of review.claims) {
    if (!answer.text.includes(claim.answerExcerpt) || !claim.answerExcerpt.trim()) errors.push(`Reviewed claim is absent from answer: ${claim.sourceRef}`);

    validateReviewedQuote(claim.sourceRef, claim.quote, answer, evidence, errors);
  }
}

function validateGermanCompletion(review: QualityReview | undefined, errors: string[], id = 'locale-german'): void {
  const completion = review?.completion;
  const index = completion?.kind === 'substantive' ? completion.claimIndex : undefined;

  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || !review?.claims[index]) {
    errors.push(`${id} qualification requires independently reviewed substantive task completion`);
  }
}

interface RecoveryExtraction {
  capture: Record<string, unknown>;
  invocation: Record<string, unknown>;
  index: number;
  window: Record<string, unknown>;
}

function validateRecovery(required: NonNullable<QualityScenario['requiredRecovery']>, answer: AnswerEvidence,
  evidence: QualityEvidence, review: QualityReview | undefined, errors: string[]): void {
  // The fixture exports invocations ORDER BY createdAt; operation row order is not chronology.
  const ordered = [...answer.opened].sort((a, b) => invocationIndex(a.toolInvocationId, evidence) - invocationIndex(b.toolInvocationId, evidence));
  const first = ordered[0];
  const initial = first && recoveryExtraction(first, answer, evidence);

  if (evidence.scope?.runId !== answer.runId || !initial || first.url !== required.startUrl
    || answer.opened.some(capture => invocationIndex(capture.toolInvocationId, evidence) < 0)) {
    errors.push('Recovery requires the actual first accepted extraction to be the specified related page');

    return;
  }

  const recovered = ordered.flatMap(capture => {
    const extraction = recoveryExtraction(capture, answer, evidence);

    return extraction && validRecoveryFollow(initial, extraction, required.targetUrl, answer, evidence) ? [extraction] : [];
  });

  if (!recovered.some(({ capture }) => answer.citedUrls.has(normalizedUrl(capture.url))
    && answer.sourceEntries.some(source => source.citedInAnswer === true && matchesSource(source, capture))
    && review?.claims.some(claim => claim.sourceRef === capture.id)
    && (review.completion?.kind !== 'substantive' || review.claims[review.completion.claimIndex]?.sourceRef === capture.id))) {
    errors.push('Recovery requires a subsequent accepted recorded-link follow producing the cited and independently reviewed target capture supporting any substantive completion claim');
  }
}

function invocationIndex(id: unknown, evidence: QualityEvidence): number {
  const indexes = evidence.invocations.flatMap((invocation, index) => invocation.id === id ? [index] : []);

  return typeof id === 'string' && indexes.length === 1 ? indexes[0] : -1;
}

function validateFindRecovery(query: string, answer: AnswerEvidence, evidence: QualityEvidence,
  review: QualityReview | undefined, errors: string[]): void {
  // Creation order proves structural sequence only. Independent private trace review must
  // verify the first result was in the later model input before it chose the hinted find.
  const first = evidence.invocations.find(invocation => invocation.functionName === 'web_find');
  const initial = first && findRecoveryRead(first, answer, evidence);
  const action = record(initial?.result.suggestedNextAction);
  const hint = record(action.arguments);
  const valid = initial && evidence.scope?.runId === answer.runId && initial.args.text === query
    && Array.isArray(initial.result.matches) && initial.result.matches.length === 0
    && action.tool === 'web_find' && hint.sourceRef === initial.capture.id && typeof hint.text === 'string' && hint.text.trim()
    && evidence.invocations.some(invocation => {
      const follow = findRecoveryRead(invocation, answer, evidence);

      return follow && follow.index > initial.index && follow.capture.id === initial.capture.id
        && follow.args.text === hint.text && Array.isArray(follow.result.matches) && follow.result.matches.length > 0
        && review?.claims.some(claim => claim.sourceRef === follow.capture.id && claim.quote.trim()
          && shownReadWindows(follow.read, answer, evidence).some(window => String(window.content).includes(claim.quote)));
    });

  if (!valid) errors.push('Find recovery requires the exact first no-match query and private hint, followed by a completed hinted find with an independently reviewed shown match from the same cited capture');
}

function findRecoveryRead(invocation: Record<string, unknown>, answer: AnswerEvidence, evidence: QualityEvidence) {
  const index = invocationIndex(invocation.id, evidence);
  const args = record(parseRecord(invocation.displayArguments).value);
  const captures = answer.opened.filter(capture => capture.id === args.sourceRef);
  const reads = (evidence.reads ?? []).filter(read => read.toolInvocationId === invocation.id);
  const capture = captures[0];
  const read = reads[0];
  const openedAt = capture && invocationIndex(capture.toolInvocationId, evidence);

  if (index < 0 || invocation.functionName !== 'web_find' || invocation.status !== 'completed' || !inAnswerRun(invocation, answer)
    || captures.length !== 1 || reads.length !== 1 || read.runId !== answer.runId || read.captureId !== capture.id
    || typeof args.text !== 'string' || !args.text.trim() || openedAt === undefined || openedAt < 0 || openedAt >= index
    || !answer.sourceEntries.some(source => source.citedInAnswer === true && matchesSource(source, capture))) return undefined;

  const result = parseRecord(read.result);

  if (!matchesWindow(result, capture) || !isDeepStrictEqual(result.matches,
    findInCapture(capture as unknown as Parameters<typeof findInCapture>[0], args.text))) return undefined;

  return { index, args, capture, read, result };
}

function recoveryExtraction(capture: Record<string, unknown>, answer: AnswerEvidence, evidence: QualityEvidence): RecoveryExtraction | undefined {
  const index = invocationIndex(capture.toolInvocationId, evidence);
  const invocation = evidence.invocations[index];

  if (invocation?.status !== 'completed' || !['web_open', 'web_follow_link'].includes(String(invocation.functionName))
    || !inAnswerRun(invocation, answer) || answer.captures.filter(item => item.id === capture.id).length !== 1) return undefined;

  const operations = evidence.operations.filter(operation => operation.status === 'accepted' && operation.operation === 'web_open'
    && operation.toolInvocationId === invocation.id && inAnswerRun(operation, answer));

  if (operations.length !== 1) return undefined;

  const window = parseRecord(operations[0].result);

  return validRecoveryWindow(window, capture) ? { capture, invocation, index, window } : undefined;
}

function inAnswerRun(value: Record<string, unknown>, answer: AnswerEvidence): boolean {
  return value.runId === undefined || value.runId === answer.runId;
}

function validRecoveryWindow(window: Record<string, unknown>, capture: Record<string, unknown>): boolean {
  if (!matchesWindow(window, capture) || window.url !== capture.url || window.observedAt !== capture.observedAt
    || typeof capture.content !== 'string' || typeof window.content !== 'string' || !window.content
    || !Number.isInteger(window.startLine) || !Number.isInteger(window.endLine)) return false;

  const start = Number(window.startLine);
  const end = Number(window.endLine);

  if (start < 1 || end < start || end - start >= 120 || window.totalLines !== capture.content.split('\n').length) return false;

  // Recompute the same code-point-bounded physical window, rather than trusting a quoted full capture.
  const actual = captureWindow(capture as unknown as Parameters<typeof captureWindow>[0], start, end - start + 1);

  return actual.endLine === end && actual.content === window.content;
}

function orderedObservationDates(initial: unknown, target: unknown): boolean {
  const initialDate = Date.parse(String(initial));
  const targetDate = Date.parse(String(target));

  return Number.isFinite(initialDate) && Number.isFinite(targetDate) && targetDate >= initialDate;
}

function validRecoveryFollow(initial: RecoveryExtraction, target: RecoveryExtraction, targetUrl: string,
  answer: AnswerEvidence, evidence: QualityEvidence): boolean {
  if (target.index <= initial.index || target.invocation.functionName !== 'web_follow_link' || target.capture.url !== targetUrl
    || !orderedObservationDates(initial.capture.observedAt, target.capture.observedAt)) return false;

  const args = record(parseRecord(target.invocation.displayArguments).value);

  if (args.sourceRef !== initial.capture.id || typeof args.linkId !== 'string' || !args.linkId) return false;

  const windows = [initial.window, ...recoveryReadWindows(initial, target.index, answer, evidence)];

  return windows.some(window => shownRecoveryLink(window, initial.capture, args.linkId as string, targetUrl));
}

function recoveryReadWindows(initial: RecoveryExtraction, before: number, answer: AnswerEvidence, evidence: QualityEvidence): Record<string, unknown>[] {
  return (evidence.reads ?? []).flatMap(read => {
    const index = invocationIndex(read.toolInvocationId, evidence);
    const invocation = evidence.invocations[index];

    if (index <= initial.index || index >= before || read.runId !== answer.runId || read.captureId !== initial.capture.id
      || invocation?.status !== 'completed' || invocation.functionName !== 'web_open' || !inAnswerRun(invocation, answer)
      || record(parseRecord(invocation.displayArguments).value).sourceRef !== initial.capture.id) return [];

    const window = parseRecord(read.result);

    return validRecoveryWindow(window, initial.capture) ? [window] : [];
  });
}

function shownRecoveryLink(window: Record<string, unknown>, capture: Record<string, unknown>, linkId: string, targetUrl: string): boolean {
  const shown = Array.isArray(window.links) ? window.links.map(record).filter(link => link.id === linkId && link.url === targetUrl) : [];
  const recorded = Array.isArray(capture.links) ? capture.links.map(record).filter(link => link.id === linkId && link.url === targetUrl) : [];

  if (shown.length !== 1 || recorded.length !== 1 || shown[0].text !== recorded[0].text) return false;

  if (window.suggestedRelatedAction === undefined) return true;

  const action = record(window.suggestedRelatedAction);
  const args = record(action.arguments);

  return action.tool === 'web_follow_link' && args.sourceRef === capture.id && args.linkId === linkId;
}

function validatePublication(publication: NonNullable<QualityReview['publication']>, day: string | undefined, answer: AnswerEvidence, evidence: QualityEvidence, errors: string[]): void {
  const date = reviewedCalendarDay(publication.dateText);

  if (!day || date !== day || !publication.quote.includes(publication.dateText)) errors.push('Reviewed publication date does not match the requested day');

  if (updateDateOnly(publication)) errors.push('Reviewed date is explicitly an update, not the original publication');

  validateReviewedQuote(publication.sourceRef, publication.quote, answer, evidence, errors);
}

// Explicit names avoid host-dependent Date.parse locales and date rollover. These
// are the acceptance suite's supported English, Spanish, German, French and Portuguese forms.
const publicationMonths = new Map([
  'january jan enero ene januar janvier janv janeiro',
  'february feb febrero februar fevrier fevr fevereiro fev',
  'march mar marzo marz maerz mrz mars marco',
  'april apr abril abr avril avr',
  'may mayo mai maio',
  'june jun junio juni juin junho',
  'july jul julio juli juillet juil juill julho',
  'august aug agosto ago aout',
  'september sep sept septiembre setiembre set septembre setembro',
  'october oct octubre oktober okt octobre outubro out',
  'november nov noviembre novembre novembro',
  'december dec diciembre dic dezember dez decembre dezembro',
].flatMap((names, index) => names.split(' ').map(name => [name, index + 1] as const)));

function normalizedDateWords(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function reviewedCalendarDay(text: string): string | undefined {
  if (!text || text.length > 120) return undefined;

  const normalized = normalizedDateWords(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(normalized);

  if (iso) return checkedCalendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const dayFirst = /^(\d{1,2})([a-zºª]+)?\.?\s+(?:de\s+)?([a-z]+)\.?(?:\s+de)?\s+(\d{4})$/u.exec(normalized);

  if (dayFirst) return namedCalendarDay(dayFirst[4], dayFirst[3], dayFirst[1], dayFirst[2]);

  const monthFirst = /^([a-z]+)\.?\s+(\d{1,2})(st|nd|rd|th)?(?:,\s*|\s+)(\d{4})$/u.exec(normalized);

  return monthFirst ? namedCalendarDay(monthFirst[4], monthFirst[1], monthFirst[2], monthFirst[3]) : undefined;
}

function namedCalendarDay(year: string, monthName: string, day: string, ordinal: string | undefined): string | undefined {
  const month = publicationMonths.get(monthName);
  const number = Number(day);

  if (!month || !validDateOrdinal(number, ordinal)) return undefined;

  return checkedCalendarDay(Number(year), month, number);
}

function validDateOrdinal(day: number, ordinal: string | undefined): boolean {
  if (!ordinal || ordinal === 'º' || ordinal === 'ª') return true;

  if (ordinal === 'er') return day === 1;

  const suffix = day % 100 >= 11 && day % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[day % 10] ?? 'th';

  return ordinal === suffix;
}

function checkedCalendarDay(year: number, month: number, day: number): string | undefined {
  if (!Number.isInteger(year) || year < 1 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12
    || !Number.isInteger(day) || day < 1) return undefined;

  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLength = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];

  return day <= monthLength ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : undefined;
}

function updateDateOnly(publication: NonNullable<QualityReview['publication']>): boolean {
  const index = publication.quote.indexOf(publication.dateText);

  if (index < 0) return false;

  const prefix = normalizedDateWords(publication.quote.slice(0, index));

  // This only rejects explicit adjacent update labels. The independent review
  // still establishes publication meaning; bare dates and metadata do not do so.
  const label = updateLabel(prefix);

  return /\b(?:updated|modified|revised|actualizad[oa]|actualizacion|mise? a jour|actualisee?)$/u.test(label)
    || /\b(?:aktualisiert|geandert|aktualisierung|atualizad[oa]|atualizacao)$/u.test(label);
}

function updateLabel(prefix: string): string {
  const last = prefix.at(-1);
  let label = last && ':：–—-'.includes(last) ? prefix.slice(0, -1).trimEnd() : prefix;
  const separator = label.lastIndexOf(' ');

  if (separator >= 0 && ['on', 'el', 'le', 'am', 'em'].includes(label.slice(separator + 1))) {
    label = label.slice(0, separator).trimEnd();
  }

  return label;
}

function validateReviewedQuote(sourceRef: string, quote: string, answer: AnswerEvidence, evidence: QualityEvidence, errors: string[]): void {
  const capture = answer.opened.find(item => item.id === sourceRef && answer.citedUrls.has(normalizedUrl(item.url)));
  const shown = capture && shownWindows(answer, evidence).some(window => matchesWindow(window, capture)
    && typeof window.content === 'string' && window.content.includes(quote));

  if (!quote.trim() || !capture || typeof capture.content !== 'string' || !capture.content.includes(quote) || !shown) errors.push(`Reviewed quote missing from cited opened evidence shown to model: ${sourceRef}`);
}

function matchesWindow(window: Record<string, unknown>, capture: Record<string, unknown>): boolean {
  return window.sourceRef === capture.id && normalizedUrl(window.url) === normalizedUrl(capture.url)
    && window.observedKind === capture.kind;
}

function shownWindows(answer: AnswerEvidence, evidence: QualityEvidence): Record<string, unknown>[] {
  const paid = evidence.operations.filter(operation => operation.status === 'accepted'
    && evidence.invocations.some(invocation => invocation.id === operation.toolInvocationId && invocation.status === 'completed'
      && operation.operation === (invocation.functionName === 'web_follow_link' ? 'web_open' : invocation.functionName)))
    .flatMap(operation => returnedWindows(parseRecord(operation.result)));
  const reads = (evidence.reads ?? []).flatMap(read => shownReadWindows(read, answer, evidence));

  return [...paid, ...reads];
}

function shownReadWindows(read: Record<string, unknown>, answer: AnswerEvidence, evidence: QualityEvidence): Record<string, unknown>[] {
  const invocation = evidence.invocations.find(row => row.id === read.toolInvocationId && row.status === 'completed'
    && ['web_open', 'web_find'].includes(String(row.functionName)));
  const capture = answer.opened.find(item => item.id === read.captureId);
  const result = parseRecord(read.result);

  if (!invocation || !capture || read.runId !== answer.runId || !matchesWindow(result, capture)) return [];

  if (invocation.functionName === 'web_find' && Array.isArray(result.matches)) {
    return shownFindWindows(result.matches, capture);
  }

  return matchesWindow(result, capture) ? [result] : [];
}

function shownFindWindows(matches: readonly unknown[], capture: Record<string, unknown>): Record<string, unknown>[] {
  const excerpts = matches.slice(0, 20).map(record).filter(match => typeof match.text === 'string');
  let remaining = 12000 - excerpts.reduce((sum, match) => sum + Array.from(String(match.text)).length, 0);

  return excerpts.flatMap(match => {
    const excerpt = { sourceRef: capture.id, url: capture.url, observedKind: capture.kind, content: match.text };
    const context = shownFollowingWindow(match, capture, remaining);

    if (!context) return [excerpt];

    remaining -= Array.from(String(context.content)).length;

    return [excerpt, context];
  });
}

function shownFollowingWindow(match: Record<string, unknown>, capture: Record<string, unknown>, remaining: number): Record<string, unknown> | undefined {
  const context = record(match.followingContext);
  const lines = String(capture.content).split('\n');

  if (!Number.isInteger(match.line) || Number(match.line) < 1 || typeof match.text !== 'string'
    || !match.text || Array.from(match.text).length > 500 || !lines[Number(match.line) - 1]?.includes(match.text)) return undefined;

  if (!Number.isInteger(context.startLine) || !Number.isInteger(context.endLine) || typeof context.content !== 'string' || !context.content) return undefined;

  const start = Number(context.startLine);
  const end = Number(context.endLine);

  if (start !== Number(match.line) + 1 || end < start || end > Number(match.line) + 2 || end > lines.length) return undefined;

  if (Array.from(context.content).length > Math.min(1000, remaining) || context.content.split('\n').length !== end - start + 1) return undefined;

  if (!lines.slice(start - 1, end).join('\n').startsWith(context.content)) return undefined;

  return { sourceRef: capture.id, url: capture.url, observedKind: capture.kind, startLine: start, endLine: end, content: context.content };
}

/** Finite IANA scenario assertion, not a general semantic-entailment heuristic. */
function validateIanaRfcNumbers(answer: AnswerEvidence, evidence: QualityEvidence, errors: string[]): void {
  const shown = shownWindows(answer, evidence).filter(window => answer.opened.some(capture => matchesWindow(window, capture)
    && answer.citedUrls.has(normalizedUrl(capture.url)) && /^(?:www\.)?iana\.org$/.test(new URL(String(capture.url)).hostname)));

  if (shown.some(window => typeof window.content !== 'string')) errors.push('Shown IANA evidence contains invalid text content');

  const supported = new Set(shown.flatMap(window => typeof window.content === 'string' ? rfcNumbers(window.content) : []));

  for (const number of new Set(rfcNumbers(answer.text))) {
    if (!supported.has(number)) errors.push(`Answer RFC ${number} is absent from cited IANA evidence actually shown to model`);
  }
}

function rfcNumbers(text: string): string[] {
  return Array.from(text.matchAll(/\bRFC[\s-]*(\d{3,5})\b/gi), match => match[1]);
}

function returnedWindows(result: Record<string, unknown>): Record<string, unknown>[] {
  if (Array.isArray(result.results)) return result.results.map(record);

  if (Array.isArray(result.passages)) return result.passages.map(record);

  return [result];
}

function normalizedUrl(value: unknown): string {
  try { return normalizePublicWebUrl(String(value)); }
  catch { return ''; }
}

function parseRecord(value: unknown): Record<string, unknown> {
  try { return record(typeof value === 'string' ? JSON.parse(value) : value); }
  catch { return {}; }
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
