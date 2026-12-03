import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { WebFinalCandidateReview } from '../../../../ports/services/WebRetrievalService.js';
import { createAIExecutionFailure } from '../../../../errors/AIExecutionFailure.js';

type AuditContext = Pick<WebFinalCandidateReview, 'evidence' | 'additionalToolContext'>;
interface DraftSpan { readonly id: string; readonly text: string }
interface EvidenceSpan extends DraftSpan {
  readonly sourceRef?: string;
  readonly contextIndex?: number;
  readonly url?: string;
  readonly observedKind?: 'search_result' | 'extracted_page';
}
interface QuotationNode {
  type: string; value?: string; children?: readonly QuotationNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}
interface QuotationOpening { mark: string; start: number }
interface QuotationRange { start: number; end: number }
type DraftNode = ReturnType<typeof fromMarkdown>['children'][number];
const sentences = new Intl.Segmenter('und', { granularity: 'sentence' });

/** Handles identify exact supplied slices. They establish neither factual support nor task completion. */
export function webAuditSpans(draft: string, context: AuditContext): {
  draftSpans: readonly DraftSpan[]; evidenceSpans: readonly EvidenceSpan[];
} {
  if (typeof draft !== 'string' || !draft.trim() || draft.length > 32_000
    || context.evidence.reduce((total, passage) => total + Array.from(passage.content).length, 0) > 24_000) fail();

  const draftSpans = draftParts(draft).map((text, index) => ({ id: `d${index + 1}`, text }));
  const evidenceSpans: EvidenceSpan[] = [];

  for (const passage of context.evidence) {
    if (!passage.sourceRef?.trim() || passage.sourceRef.length > 200 || !passage.content.trim()) fail();

    for (const text of evidenceParts(passage.content)) {
      evidenceSpans.push({ id: `e${evidenceSpans.length + 1}`, sourceRef: passage.sourceRef, url: passage.url,
        observedKind: passage.observedKind, text });
    }
  }

  context.additionalToolContext?.forEach((content, contextIndex) => {
    for (const text of evidenceParts(content)) {
      evidenceSpans.push({ id: `e${evidenceSpans.length + 1}`, contextIndex, text });
    }
  });

  if (draftSpans.length > 200 || evidenceSpans.length > 200) fail();

  return { draftSpans, evidenceSpans };
}

function draftParts(draft: string): string[] {
  const root = fromMarkdown(draft, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const parts: string[] = [];
  let cursor = 0;
  let previousType: DraftNode['type'] | undefined;

  for (const node of root.children) {
    cursor = appendDraftNode(parts, draft, node, cursor, previousType);
    previousType = node.type;
  }

  if (parts.length) parts[parts.length - 1] += draft.slice(cursor);

  if (!parts.length || parts.join('') !== draft) fail();

  return parts;
}

function appendDraftNode(parts: string[], draft: string, node: DraftNode, cursor: number,
  previousType: DraftNode['type'] | undefined): number {
  const { start, end } = draftNodeRange(node, cursor);
  const gap = draft.slice(cursor, start);

  if (parts.length) parts[parts.length - 1] += gap;

  const text = draft.slice(start, end);
  // Keep the final prose sentence and its immediately following code auditable as one complete assertion.
  if (node.type === 'code' && previousType === 'paragraph') {
    parts[parts.length - 1] += text;

    return end;
  }

  const chunks = draftNodeChunks(draft, node, start, end);

  if (!parts.length) chunks[0] = gap + chunks[0];

  parts.push(...chunks);

  return end;
}

function draftNodeChunks(draft: string, node: DraftNode, start: number, end: number): string[] {
  const text = draft.slice(start, end);

  if (node.type === 'paragraph') return paragraphSentences(text, node, start);

  if (node.type !== 'list') return [text];

  // Different items may rely on different sources. Keep each item's nested
  // qualifiers and code together so pruning cannot detach a claim's conditions.
  const starts = node.children.map(item => draftNodeRange(item, start).start);

  return starts.map((itemStart, index) => draft.slice(itemStart, starts[index + 1] ?? end));
}

function draftNodeRange(node: Pick<DraftNode, 'position'>, cursor: number): { start: number; end: number } {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;

  if (start === undefined || end === undefined || start < cursor || end <= start) fail();

  return { start, end };
}

function paragraphSentences(text: string, node: ReturnType<typeof fromMarkdown>['children'][number], offset: number): string[] {
  // Keep a boundary inside inline Markdown together, including links, emphasis and code.
  const protectedRanges = 'children' in node ? node.children.filter(child => child.type !== 'text').map(child => ({
    start: (child.position?.start.offset ?? offset) - offset,
    end: (child.position?.end.offset ?? offset) - offset,
  })) : [];

  protectedRanges.push(...quotationRanges(node, text, offset));

  const parts: string[] = [];
  let start = 0;

  for (const segment of sentences.segment(text)) {
    const end = segment.index + segment.segment.length;

    if (protectedRanges.some(range => range.start < end && end < range.end)) continue;

    parts.push(text.slice(start, end));
    start = end;
  }

  if (start < text.length) parts.push(text.slice(start));

  return parts;
}

function quotationRanges(root: QuotationNode, text: string, offset: number): QuotationRange[] {
  const ranges: QuotationRange[] = [];
  const stack = [root];
  let opening: QuotationOpening | undefined;

  while (stack.length) {
    const node = stack.pop()!;

    if (['inlineCode', 'code', 'html', 'image', 'imageReference'].includes(node.type)) continue;

    opening = appendTextQuotationRanges(node, text, offset, ranges, opening);

    for (let index = (node.children?.length ?? 0) - 1; index >= 0; index -= 1) stack.push(node.children![index]);
  }

  return ranges;
}

function appendTextQuotationRanges(node: QuotationNode, text: string, offset: number,
  ranges: QuotationRange[], opening: QuotationOpening | undefined): QuotationOpening | undefined {
  if (node.type !== 'text' || !node.value || !node.position) return opening;

  const start = (node.position.start.offset ?? offset) - offset;
  const end = (node.position.end.offset ?? offset) - offset;
  const literal = text.slice(start, end) === node.value;

  for (let index = 0; index < node.value.length; index += 1) {
    const mark = node.value[index];

    if (opening && closesQuotation(mark, opening)) {
      ranges.push({ start: opening.start, end: literal ? start + index + 1 : end });
      opening = undefined;
    } else if (!opening && (mark === '"' || mark === '“' || mark === '„' || mark === '«')) {
      // Decoded entities/escapes retain their complete text-node boundary.
      opening = { mark, start: literal ? start + index : start };
    }
  }

  return opening;
}

function closesQuotation(mark: string, opening: QuotationOpening): boolean {
  return (mark === '"' && opening.mark === '"') || (mark === '”' && opening.mark === '“')
    || ((mark === '“' || mark === '”') && opening.mark === '„')
    || (mark === '»' && opening.mark === '«');
}

function evidenceParts(content: string): string[] {
  const parts: string[] = [];
  let start = 0;

  for (const match of content.matchAll(/\r?\n[\t ]*\r?\n/gu)) {
    const end = match.index + match[0].length;

    parts.push(...boundedChunks(content.slice(start, end)));
    start = end;
  }

  if (start < content.length) parts.push(...boundedChunks(content.slice(start)));
  // The renderer requires a nonblank witness; retain every byte of meaningful chunks.
  return parts.filter(part => Boolean(part.trim()));
}

function boundedChunks(text: string): string[] {
  const parts: string[] = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + 1500, text.length);

    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end - 1);

      if (newline >= start) end = newline + 1;
      else if (/[\uD800-\uDBFF]/u.test(text[end - 1]) && /[\uDC00-\uDFFF]/u.test(text[end])) end -= 1;
    }

    parts.push(text.slice(start, end));
    start = end;
  }

  return parts;
}

function fail(): never {
  throw createAIExecutionFailure('web_citation_unverified');
}
