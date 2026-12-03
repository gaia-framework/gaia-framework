import type { WebAuditAssessment, WebAuditAssessmentSpans, WebAuditClaimSupport, WebAuditRequestSpan } from './WebAuditAssessmentPolicy.js';

type RequestIssue = 'unresolved' | 'missing_assessment' | 'discarded_answer' | 'publication_unverified';
type RequestRevisionItem = { readonly kind: 'request'; readonly text: string; readonly issue: RequestIssue; readonly truncated: boolean };
export type WebAuditRevisionItem =
  | { readonly kind: 'claim'; readonly text: string; readonly support: Exclude<WebAuditClaimSupport, 'supported'>; readonly truncated: boolean }
  | RequestRevisionItem;
export interface WebAuditRevisionContext {
  readonly items: readonly WebAuditRevisionItem[];
  readonly omittedCount: number;
}

const encoder = new TextEncoder();

/** Call only after every assessment row and reference has passed validation; gap IDs are server-derived. */
export function webAuditRevisionContext(assessment: WebAuditAssessment, spans: WebAuditAssessmentSpans,
  requests: readonly WebAuditRequestSpan[], selected: ReadonlyMap<string, string | null>,
  publicationRequestGaps: ReadonlySet<string> = new Set()): WebAuditRevisionContext {
  const requestsWithIssues = requestRevisionItems(assessment.requests, requests, selected, publicationRequestGaps);
  const publicationItems = requestsWithIssues.filter(item => item.issue === 'publication_unverified');
  const otherRequests = requestsWithIssues.filter(item => item.issue !== 'publication_unverified');
  const claims = claimRevisionItems(assessment.claims, spans);

  return mergeWebAuditRevisionContext(undefined, { items: [...publicationItems, ...claims, ...otherRequests], omittedCount: 0 });
}

function claimRevisionItems(claims: WebAuditAssessment['claims'], spans: WebAuditAssessmentSpans): WebAuditRevisionItem[] {
  const items: WebAuditRevisionItem[] = [];

  for (const claim of claims) {
    if (claim.support === 'supported') continue;

    const draft = spans.draftSpans.find(span => span.id === claim.draftSpanId)!;

    items.push({ kind: 'claim', ...boundedText(draft.text), support: claim.support });
  }

  return items;
}

function requestRevisionItems(rows: WebAuditAssessment['requests'], requests: readonly WebAuditRequestSpan[],
  selected: ReadonlyMap<string, string | null>, publicationRequestGaps: ReadonlySet<string>): RequestRevisionItem[] {
  const items: RequestRevisionItem[] = [];

  for (const request of requests) {
    if (!request.active) continue;

    const row = rows.find(item => item.requestSpanId === request.id);
    const issue = publicationRequestGaps.has(request.id) ? 'publication_unverified' : requestIssue(row, selected);

    if (issue) items.push({ kind: 'request', ...boundedText(request.text), issue });
  }

  return items;
}

function requestIssue(row: WebAuditAssessment['requests'][number] | undefined,
  selected: ReadonlyMap<string, string | null>): RequestIssue | undefined {
  if (!row) return 'missing_assessment';

  if (row.status === 'unresolved') return 'unresolved';

  if (row.draftSpanIds.some(id => !selected.has(id))) return 'discarded_answer';

  if ((row.status === 'addressed' || row.status === 'limited') && !row.draftSpanIds.length) return 'discarded_answer';

  return undefined;
}

/** Execution-local fallible feedback; it never supplies evidence, old span handles or an automatic claim ban. */
export function mergeWebAuditRevisionContext(previous: WebAuditRevisionContext | undefined,
  next: WebAuditRevisionContext): WebAuditRevisionContext {
  const items: WebAuditRevisionItem[] = [];
  const seen = new Set<string>();
  let omittedCount = (previous?.omittedCount ?? 0) + next.omittedCount;

  for (const item of [...next.items, ...previous?.items ?? []]) {
    const key = JSON.stringify([item.kind, item.text]);

    if (seen.has(key)) continue;

    seen.add(key);

    const bounded = Object.freeze({ ...item, ...boundedText(item.text, item.truncated) });

    if (items.length >= 8 || transportBytes([...items, bounded]) > 4000) omittedCount += 1;
    else items.push(bounded);
  }

  return Object.freeze({ items: Object.freeze(items), omittedCount });
}

function boundedText(text: string, truncated = false): { text: string; truncated: boolean } {
  const characters = Array.from(text);

  return { text: characters.slice(0, 400).join(''), truncated: truncated || characters.length > 400 };
}

function transportBytes(items: readonly WebAuditRevisionItem[]): number {
  return encoder.encode(JSON.stringify(JSON.stringify({ items }))).byteLength;
}
