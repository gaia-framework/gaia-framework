import type { WebCapture } from '../../../../models/web/WebCapture.js';
import type { ToolInvocation } from '../../../../models/tools/ToolInvocation.js';
import type { WebEvidenceObservation } from '../../../../ports/repositories/web/WebRetrievalRepository.js';
import type { WebFinalCandidateRead, WebFinalCandidateReview } from '../../../../ports/services/WebRetrievalService.js';
import { captureWindow, normalizePublicWebUrl } from '../../retrieval/WebCapturePolicy.js';

const searchKeys = new Set(['query', 'topic', 'searchDepth', 'maxResults', 'includeDomains', 'excludeDomains',
  'startDate', 'endDate', 'language', 'filterByLanguage', 'filterByPublishedDate']);

type Sources = Map<string, WebFinalCandidateReview['sources'][number]>;
interface PlanningContext {
  sources: Sources;
  searches: WebFinalCandidateReview['searches'][number][];
  reads: WebFinalCandidateRead[];
}

/** Query history is planning context; source handles still require actual immutable returned observations. */
export function buildWebFinalCandidateContext(runId: string, captures: readonly WebCapture[], invocations: readonly ToolInvocation[], observations: readonly WebEvidenceObservation[]): Pick<WebFinalCandidateReview, 'searches' | 'sources' | 'readHistory'> {
  const byId = new Map(invocations.filter(item => item.status === 'completed').map(item => [item.id, item]));
  const state: PlanningContext = { sources: new Map(), searches: [], reads: [] };

  for (const observation of observations.slice(-128)) {
    const invocation = byId.get(observation.toolInvocationId);
    const result = record(observation.result);

    if (!invocation || !result) continue;

    appendRecordedSearch(runId, invocation, observation, result, state.searches);

    const results = Array.isArray(result.results) ? result.results.map(record) : [result];

    for (const shown of results) {
      processShownSource(runId, invocation, shown, Array.isArray(result.results), captures, state);
    }
  }

  return { searches: state.searches.slice(-12), sources: [...state.sources.values()].slice(-12).reverse(), readHistory: boundedReadHistory(state.reads) };
}

function appendRecordedSearch(runId: string, invocation: ToolInvocation, observation: WebEvidenceObservation,
  result: Record<string, unknown>, searches: PlanningContext['searches']): void {
  if (invocation.runId !== runId || invocation.functionName !== 'web_search' || !Array.isArray(result.results)) return;

  const args: Record<string, unknown> | undefined = observation.canonicalSearchRequest
    ? { ...structuredClone(observation.canonicalSearchRequest) } : record(invocation.displayArguments?.value);

  if (args && typeof args.query === 'string' && args.query.length <= 400 && Object.keys(args).every(key => searchKeys.has(key))) {
    searches.push({ invocationId: invocation.id, arguments: args, resultCount: result.results.length });
  }
}

function processShownSource(runId: string, invocation: ToolInvocation, shown: Record<string, unknown> | undefined,
  search: boolean, captures: readonly WebCapture[], state: PlanningContext): void {
  if (!shown) return;

  const capture = captures.find(item => item.id === shown.sourceRef && item.url === shown.url && item.kind === shown.observedKind);

  if (!capture || !validShownSource(capture, shown, search)) return;

  if (search && capture.toolInvocationId !== invocation.id) return;

  const read = recordedRead(runId, invocation, capture, shown, captures, state.sources);

  if (read) state.reads.push(read);

  const previous = state.sources.get(capture.id);
  const links = recordedLinks(capture, shown);

  state.sources.delete(capture.id);
  state.sources.set(capture.id, { sourceRef: capture.id, observedKind: capture.kind,
    links: [...new Map([...(previous?.links ?? []), ...links].map(link => [link.id, link])).values()].slice(0, 100) });
}

function recordedLinks(capture: WebCapture, shown: Record<string, unknown>): WebFinalCandidateReview['sources'][number]['links'] {
  if (!Array.isArray(shown.links)) return [];

  return shown.links.flatMap(value => {
    const link = record(value);
    const authorized = capture.links.find(item => item.id === link?.id && item.url === link.url);

    return authorized ? [{ id: authorized.id, url: authorized.url, text: authorized.text?.slice(0, 120) }] : [];
  }).slice(0, 100);
}

/** Origins explain recorded execution, using the same canonical display-argument trust as search planning. */
function recordedRead(runId: string, invocation: ToolInvocation, capture: WebCapture, shown: Record<string, unknown>,
  captures: readonly WebCapture[], sources: ReadonlyMap<string, WebFinalCandidateReview['sources'][number]>): WebFinalCandidateRead | undefined {
  const tool = invocation.functionName;

  if (invocation.runId !== runId || !['web_open', 'web_find', 'web_follow_link'].includes(tool)) return undefined;

  const find = tool === 'web_find';

  if (find !== Array.isArray(shown.matches)) return undefined;

  if (!find && !validShownWindow(capture, shown)) return undefined;

  const args = record(invocation.displayArguments?.value);
  const origin = readOrigin(tool, args, capture, captures, sources);

  return { invocationId: invocation.id, tool: tool as WebFinalCandidateRead['tool'], sourceRef: capture.id, url: capture.url,
    ...(find ? { matchCount: (shown.matches as unknown[]).length }
      : { startLine: Number(shown.startLine), endLine: Number(shown.endLine),
        ...cachedReadPlanning(capture, Number(shown.startLine), Number(shown.endLine)) }), ...(origin ? { origin } : {}) };
}

/** Called only after actual-window validation; observation-supplied planning fields confer no bounds. */
function cachedReadPlanning(capture: WebCapture, startLine: number, endLine: number) {
  const current = captureWindow(capture, startLine, endLine - startLine + 1);
  const previousCount = Math.min(80, current.startLine - 1);
  const nextCount = Math.min(80, current.totalLines - current.endLine);
  const previous = previousCount > 0 ? cachedWindowRange(capture, current.startLine - previousCount, previousCount) : undefined;
  const next = nextCount > 0 ? cachedWindowRange(capture, current.endLine + 1, nextCount) : undefined;

  return { totalLines: current.totalLines,
    ...(previous || next ? { cachedWindows: { ...(previous ? { previous } : {}), ...(next ? { next } : {}) } } : {}) };
}

function cachedWindowRange(capture: WebCapture, startLine: number, lineCount: number) {
  if (startLine > 100000) return undefined;

  const window = captureWindow(capture, startLine, lineCount);

  return { startLine: window.startLine, endLine: window.endLine, lineCount: window.endLine - window.startLine + 1 };
}

function readOrigin(tool: string, args: Record<string, unknown> | undefined, target: WebCapture,
  captures: readonly WebCapture[], sources: ReadonlyMap<string, WebFinalCandidateReview['sources'][number]>): WebFinalCandidateRead['origin'] {
  if (!args) return undefined;

  if (tool === 'web_follow_link') return linkOrigin(args, target, captures, sources);

  if (boundedId(args.sourceRef)) return sourceOrigin(tool, args.sourceRef, target, captures);

  return tool === 'web_open' ? urlOrigin(args.url, target.url) : undefined;
}

function linkOrigin(args: Record<string, unknown>, target: WebCapture, captures: readonly WebCapture[],
  sources: ReadonlyMap<string, WebFinalCandidateReview['sources'][number]>): WebFinalCandidateRead['origin'] {
  if (!boundedId(args.sourceRef) || !boundedId(args.linkId)) return undefined;

  const parent = captures.find(capture => capture.id === args.sourceRef);

  if (!hasLink(parent?.links, args.linkId, target.url) || !hasLink(sources.get(args.sourceRef)?.links, args.linkId, target.url)) return undefined;

  return { kind: 'link', sourceRef: args.sourceRef, linkId: args.linkId };
}

function hasLink(links: WebCapture['links'] | undefined, id: string, url: string): boolean {
  return Boolean(links?.some(link => link.id === id && link.url === url));
}

function sourceOrigin(tool: string, sourceRef: string, target: WebCapture, captures: readonly WebCapture[]): WebFinalCandidateRead['origin'] {
  const input = captures.find(capture => capture.id === sourceRef);

  if (input?.url !== target.url || (tool === 'web_find' && input.id !== target.id)) return undefined;

  return { kind: 'source', sourceRef };
}

function urlOrigin(value: unknown, targetUrl: string): WebFinalCandidateRead['origin'] {
  if (typeof value !== 'string' || value.length > 2048) return undefined;

  try { return normalizePublicWebUrl(value) === targetUrl ? { kind: 'url', url: value } : undefined; }
  catch { return undefined; }
}

function boundedReadHistory(reads: readonly WebFinalCandidateRead[]): NonNullable<WebFinalCandidateReview['readHistory']> {
  const selected: WebFinalCandidateRead[] = [];
  const bytes = new TextEncoder();
  // Preserve the initial navigation step and newest reads without copying passage text or unbounded arguments.
  const candidates = reads.length ? [reads[0], ...reads.slice(1).reverse()] : [];

  for (const read of candidates) {
    if (!boundedId(read.invocationId) || !boundedId(read.sourceRef) || read.url.length > 2048
      || selected.length >= 24 || bytes.encode(JSON.stringify([...selected, read])).byteLength > 12_000) continue;

    selected.push(read);
  }

  const included = new Set(selected);

  return { reads: reads.filter(read => included.has(read)), omittedCount: reads.length - selected.length };
}

function boundedId(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= 200;
}

function validShownSource(capture: WebCapture, shown: Record<string, unknown>, search: boolean): boolean {
  if (search) return validSearchSource(capture, shown);

  // A find result names a previously authorized source even when there are no matching lines. It is planning context, never passage proof.
  if (Array.isArray(shown.matches)) return true;

  return validShownWindow(capture, shown);
}

function validSearchSource(capture: WebCapture, shown: Record<string, unknown>): boolean {
  return capture.kind === 'search_result' && shown.observedAt === capture.observedAt
    && typeof shown.snippet === 'string' && capture.content.startsWith(shown.snippet);
}

function validShownWindow(capture: WebCapture, shown: Record<string, unknown>): boolean {
  if (capture.kind !== 'extracted_page' || shown.observedAt !== capture.observedAt || !Number.isInteger(shown.startLine)
    || !Number.isInteger(shown.endLine) || Number(shown.startLine) < 1 || Number(shown.endLine) < Number(shown.startLine)) return false;

  const expected = captureWindow(capture, Number(shown.startLine), Number(shown.endLine) - Number(shown.startLine) + 1);

  return expected.endLine === shown.endLine && expected.content === shown.content;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
