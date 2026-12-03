import type { WebFinalCandidateReview } from '../../../ports/services/WebRetrievalService.js';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { createAIExecutionFailure } from '../../../errors/AIExecutionFailure.js';
import { parseGroundedWebAnswer, parseWebReviewJson } from './WebGroundingReviewPolicy.js';
import { extractCitedWebUrlsInRange, createAttributedWebQuotationInspector } from '../evidence/WebCitationPolicy.js';
import { normalizePublicWebUrl } from '../retrieval/WebCapturePolicy.js';
import type { webAuditSpans } from './audit/WebAuditSpanPolicy.js';

interface EvidenceBlock {
  text: string;
  sourceRef?: string;
  url?: string;
  unobservedQuote: boolean;
  quotationEvidence?: readonly string[];
  missingWitness?: true;
}

type WebEvidenceInspection = { kind: 'final'; text: string } | { kind: 'unobserved_quote' };
type WebRevisionEvidenceInspection = WebEvidenceInspection
  | { kind: 'missing_witness'; unobservedQuote: boolean; sourceMismatch?: true }
  | { kind: 'source_mismatch'; unobservedQuote: boolean };
type AuditEvidenceSpan = ReturnType<typeof webAuditSpans>['evidenceSpans'][number];
interface MarkdownReferenceNode {
  readonly type: string;
  readonly children?: readonly MarkdownReferenceNode[];
}

/** Closed handles select supplied slices; their correspondence remains a fallible semantic judgment. */
export function parseWebEvidenceAnswer(text: string, context: WebFinalCandidateReview,
  spans: ReturnType<typeof webAuditSpans>): { kind: 'final'; text: string } {
  const result = inspectWebEvidenceAnswer(text, context, spans);

  if (result.kind === 'unobserved_quote') fail();

  return result;
}

/** Quote-only recovery is distinguishable only after every structural and source check succeeds. */
export function inspectWebEvidenceAnswer(text: string, context: WebFinalCandidateReview,
  spans: ReturnType<typeof webAuditSpans>): WebEvidenceInspection {
  const result = inspectEvidenceSelection(text, context, spans, false);

  if (result.kind === 'missing_witness' || result.kind === 'source_mismatch') fail();

  return result;
}

/** Missing witnesses and known cross-source selections are revision diagnostics, never rendered answers. */
export function inspectWebEvidenceAnswerForRevision(text: string, context: WebFinalCandidateReview,
  spans: ReturnType<typeof webAuditSpans>): WebRevisionEvidenceInspection {
  return inspectEvidenceSelection(text, context, spans, true);
}

function inspectEvidenceSelection(text: string, context: WebFinalCandidateReview,
  spans: ReturnType<typeof webAuditSpans>, allowRevision: boolean): WebRevisionEvidenceInspection {
  const { blocks, answer } = validatedAnswerSelection(text, context, spans, allowRevision);
  const sourceRefs = [...new Set(blocks.flatMap(block => block.sourceRef ? [block.sourceRef] : []))];
  // The existing grounded-answer source bound also applies to a selection inspected only for revision.
  if (sourceRefs.length > 12) fail();

  const missingWitness = blocks.some(block => block.missingWitness);
  const mismatch = inspectAnswerBlockUrls(answer, blocks, context, allowRevision ? spans : undefined);
  // A combined gap may diagnose literal shown links, never borrow a reference through an unassigned block.
  assertCombinedSelectionReferences(answer, missingWitness, mismatch);

  if (missingWitness) {
    return { kind: 'missing_witness', ...(mismatch ? { sourceMismatch: true as const } : {}),
      unobservedQuote: blocks.some(block => block.unobservedQuote) };
  }

  if (mismatch) return { kind: 'source_mismatch', unobservedQuote: blocks.some(block => block.unobservedQuote) };

  if (!sourceRefs.length) fail();

  const citations = sourceRefs.map(sourceRef => ({ sourceRef }));
  const rendered = parseGroundedWebAnswer(JSON.stringify({ answer, citations }), context.evidence, context.managedUrls);

  return blocks.some(block => block.unobservedQuote) ? { kind: 'unobserved_quote' } : { kind: 'final', text: rendered };
}

function assertCombinedSelectionReferences(answer: string, missingWitness: boolean, mismatch: boolean): void {
  if (missingWitness && mismatch && hasMarkdownReferences(answer)) fail();
}

function hasMarkdownReferences(markdown: string): boolean {
  const document = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const nodes: MarkdownReferenceNode[] = [document];

  while (nodes.length) {
    const node = nodes.pop()!;

    if (node.type === 'linkReference' || node.type === 'footnoteReference') return true;

    if (node.children) for (const child of node.children) nodes.push(child);
  }

  return false;
}

function validatedAnswerSelection(text: string, context: WebFinalCandidateReview,
  spans: ReturnType<typeof webAuditSpans>, allowMissingWitness: boolean) {
  const value = record(parseWebReviewJson(text));

  if (!value || !validEnvelope(value)
    || !Array.isArray(value.blocks) || !value.blocks.length || value.blocks.length > spans.draftSpans.length) fail();

  const blocks = value.blocks.map(block => parseBlock(block, context, spans, allowMissingWitness));

  assertDraftOrder(value.blocks, spans);

  const answer = blocks.map(block => block.text).join('\n\n');

  if (answer.length > 32_000) fail();

  const inspectQuotations = createAttributedWebQuotationInspector(answer);
  let start = 0;

  for (const block of blocks) {
    const end = start + block.text.length;

    if (block.quotationEvidence) block.unobservedQuote = inspectQuotations(block.quotationEvidence, { start, end }).length > 0;

    start = end + 2;
  }

  return { blocks, answer };
}

function assertDraftOrder(blocks: readonly unknown[], spans: ReturnType<typeof webAuditSpans>): void {
  let previous = -1;

  for (const block of blocks) {
    const index = spans.draftSpans.findIndex(span => span.id === record(block)?.draftSpanId);

    if (index <= previous) fail();

    previous = index;
  }
}

function validEnvelope(value: Record<string, unknown>): boolean {
  return value.kind === 'final' ? exactKeys(value, ['kind', 'blocks'])
    : value.kind === 'limitation' && exactKeys(value, ['kind', 'blocks', 'stop']) && validStop(value.stop);
}

/** An empty, otherwise valid limitation can request native recovery, never a rendered answer. */
export function isEmptyWebEvidenceLimitation(value: unknown): boolean {
  const envelope = record(value);

  return Boolean(envelope?.kind === 'limitation' && validEnvelope(envelope)
    && Array.isArray(envelope.blocks) && envelope.blocks.length === 0);
}

function validStop(value: unknown): boolean {
  const stop = record(value);

  return Boolean(stop && exactKeys(stop, ['reason', 'detail'])
    && (stop.reason === 'scope_or_limit' || stop.reason === 'no_useful_path') && boundedText(stop.detail, 400));
}

function parseBlock(value: unknown, context: WebFinalCandidateReview, spans: ReturnType<typeof webAuditSpans>,
  allowMissingWitness: boolean): EvidenceBlock {
  const { block, text } = selectedDraft(value, spans);

  if (allowMissingWitness && block.evidenceSpanId === null) {
    return { text, missingWitness: true, unobservedQuote: false };
  }

  const evidence = spans.evidenceSpans.find(span => span.id === block.evidenceSpanId);

  if (!evidence || !boundedText(evidence.text, 1500)) fail();

  return evidence.sourceRef !== undefined ? managedEvidenceBlock(text, evidence, context) : completedContextBlock(text, evidence, context);
}

function selectedDraft(value: unknown, spans: ReturnType<typeof webAuditSpans>) {
  const block = record(value);

  if (!block || !exactKeys(block, ['draftSpanId', 'evidenceSpanId'])) fail();

  const draft = spans.draftSpans.find(span => span.id === block.draftSpanId);

  if (!draft || !boundedText(draft.text, 32_000)) fail();

  return { block, text: draft.text };
}

function managedEvidenceBlock(text: string, evidence: AuditEvidenceSpan, context: WebFinalCandidateReview): EvidenceBlock {
  if (evidence.contextIndex !== undefined || !context.evidence.some(passage => passage.sourceRef === evidence.sourceRef
    && passage.url === evidence.url && passage.content.includes(evidence.text))) fail();

  return sourceBlock({ text, sourceRef: evidence.sourceRef, quote: evidence.text }, context);
}

function completedContextBlock(text: string, evidence: AuditEvidenceSpan, context: WebFinalCandidateReview): EvidenceBlock {
  if (evidence.url !== undefined || typeof evidence.contextIndex !== 'number'
    || !Number.isInteger(evidence.contextIndex) || evidence.contextIndex < 0) fail();

  const shown = context.additionalToolContext?.[evidence.contextIndex];

  if (typeof shown !== 'string' || !shown.includes(evidence.text)) fail();

  return { text, unobservedQuote: false, quotationEvidence: [shown] };
}

function sourceBlock(block: { text: string; quote: string; sourceRef: unknown }, context: WebFinalCandidateReview) {
  if (!boundedText(block.sourceRef, 200)) fail();
  // New block witnesses copy actual handles, never the legacy URL-alias compatibility path.
  const passages = context.evidence.filter(passage => passage.sourceRef === block.sourceRef && passage.content.trim());

  if (!passages.some(passage => passage.content.includes(block.quote)) || new Set(passages.map(passage => passage.url)).size !== 1) fail();

  return { text: block.text, sourceRef: block.sourceRef, url: authorizedUrl(passages[0].url),
    unobservedQuote: false, quotationEvidence: passages.map(passage => passage.content) };
}

function inspectAnswerBlockUrls(answer: string, blocks: readonly EvidenceBlock[], context: WebFinalCandidateReview,
  revisionSpans?: ReturnType<typeof webAuditSpans>): boolean {
  const managedUrls = new Set([...(context.managedUrls ?? []), ...context.evidence.map(passage => passage.url)].map(authorizedUrl));
  const aliases = new Map(blocks.flatMap(block => block.sourceRef && block.url ? [[block.sourceRef, block.url] as const] : []));
  const shownUrls = revisionSpans && new Set(revisionSpans.evidenceSpans.filter(span => currentManagedEvidence(span, context)).map(span => authorizedUrl(span.url)));
  let mismatch = false;
  let start = 0;

  for (const block of blocks) {
    const end = start + block.text.length;
    // Resolve references and footnotes in the complete answer, then bind each callsite to its own block.
    const urls = extractCitedWebUrlsInRange(answer, start, end, aliases);

    if (block.missingWitness) assertMissingBlockTargets(urls, managedUrls, shownUrls);
    else if (inspectBlockUrls(urls, block.url, managedUrls, shownUrls)) mismatch = true;

    start = end + 2;
  }

  return mismatch;
}

function assertMissingBlockTargets(urls: ReadonlySet<string>, managedUrls: ReadonlySet<string>, shownUrls?: ReadonlySet<string>): void {
  for (const url of urls) {
    if (managedUrls.has(url) && !shownUrls?.has(url)) fail();
  }
}

function inspectBlockUrls(urls: ReadonlySet<string>, ownUrl: string | undefined, managedUrls: ReadonlySet<string>,
  shownUrls: ReadonlySet<string> | undefined): boolean {
  let mismatch = false;

  for (const url of urls) {
    if (!managedUrls.has(url) || url === ownUrl) continue;

    if (ownUrl === undefined || !shownUrls?.has(url)) fail();

    mismatch = true;
  }

  return mismatch;
}

function currentManagedEvidence(span: AuditEvidenceSpan, context: WebFinalCandidateReview): span is AuditEvidenceSpan & { url: string } {
  if (!boundedText(span.sourceRef, 200) || !boundedText(span.text, 1500)
    || span.contextIndex !== undefined || span.url === undefined) return false;

  const passages = context.evidence.filter(passage => passage.sourceRef === span.sourceRef);

  return passages.some(passage => passage.url === span.url && passage.content.includes(span.text))
    && passages.every(passage => passage.url === span.url);
}

function authorizedUrl(value: string): string {
  try { return normalizePublicWebUrl(value); } catch { fail(); }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= max;
}

function fail(): never {
  throw createAIExecutionFailure('web_citation_unverified');
}
