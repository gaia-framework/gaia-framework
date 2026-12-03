import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { createAIExecutionFailure } from '../../../errors/AIExecutionFailure.js';

export interface WebPublicationEvidenceWitness {
  readonly role: 'original_publication';
  readonly evidenceSpanId: string;
  readonly value: string;
}

export interface WebPublicationEvidenceSpan {
  readonly id: string;
  readonly text: string;
  readonly sourceRef?: string;
  readonly url?: string;
  readonly observedKind?: 'extracted_page' | 'search_result';
}

export type WebPublicationEvidenceDecision = 'accepted' | 'needsRevision';

type MarkdownRoot = ReturnType<typeof fromMarkdown>;
type MarkdownNode = MarkdownRoot | MarkdownRoot['children'][number];
const omittedNodes = new Set(['code', 'inlineCode', 'image', 'imageReference', 'html', 'definition']);
const inlineParents = new Set(['paragraph', 'heading', 'link', 'linkReference', 'emphasis', 'strong', 'delete', 'tableCell']);

/** Bind a declared date to shown article text. Its publication role and null classification remain fallible model judgments. */
export function validateWebPublicationEvidence(value: unknown, selectedEvidenceSpanId: string | null,
  evidenceSpans: readonly WebPublicationEvidenceSpan[]): WebPublicationEvidenceDecision {
  const publication = publicationWitness(value);

  if (publication === null) return 'accepted';

  if (!Array.isArray(evidenceSpans) || evidenceSpans.length > 200) fail();

  const dateSpan = knownSpan(publication.evidenceSpanId, evidenceSpans);

  if (selectedEvidenceSpanId === null) return 'needsRevision';

  const selected = knownSpan(selectedEvidenceSpanId, evidenceSpans);

  assertSameSource(dateSpan, selected);

  if (!shownArticleSpan(dateSpan) || !shownArticleSpan(selected)) return 'needsRevision';

  return visibleSourceText(dateSpan.text).includes(publication.value) ? 'accepted' : 'needsRevision';
}

function publicationWitness(value: unknown): WebPublicationEvidenceWitness | null {
  if (value === null) return null;

  const witness = record(value);

  if (!witness || !exactKeys(witness, ['role', 'evidenceSpanId', 'value'])) fail();

  if (witness.role !== 'original_publication' || !boundedId(witness.evidenceSpanId) || !literalDateValue(witness.value)) fail();

  return witness as unknown as WebPublicationEvidenceWitness;
}

function literalDateValue(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= 120
    && /\p{N}/u.test(value) && !value.includes('\0');
}

function boundedId(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= 200;
}

function knownSpan(id: unknown, spans: readonly WebPublicationEvidenceSpan[]): WebPublicationEvidenceSpan {
  if (!boundedId(id)) fail();

  const matches = spans.filter(span => span?.id === id);

  if (matches.length !== 1) fail();

  return matches[0];
}

function assertSameSource(dateSpan: WebPublicationEvidenceSpan, selected: WebPublicationEvidenceSpan): void {
  if (differentRecordedValue(dateSpan.sourceRef, selected.sourceRef) || differentRecordedValue(dateSpan.url, selected.url)) fail();
}

function differentRecordedValue(left: unknown, right: unknown): boolean {
  return typeof left === 'string' && typeof right === 'string' && left !== right;
}

function shownArticleSpan(span: WebPublicationEvidenceSpan): boolean {
  return span.observedKind === 'extracted_page' && boundedId(span.sourceRef)
    && typeof span.url === 'string' && Boolean(span.url.trim()) && typeof span.text === 'string';
}

/** Destinations and executable/hidden Markdown cannot become a date-bearing article witness. */
function visibleSourceText(markdown: string): string {
  const document = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });

  return renderedText([document], true);
}

function renderedText(nodes: readonly MarkdownNode[], omitAddresses: boolean): string {
  const stack: (MarkdownNode | string)[] = [...nodes].reverse();
  const parts: string[] = [];

  while (stack.length) {
    const node = stack.pop()!;

    if (typeof node === 'string') parts.push(node);
    else if (omittedNodes.has(node.type) || (omitAddresses && addressLabel(node))) parts.push('\0');
    else if (node.type === 'text') parts.push(node.value);
    else if (node.type === 'break') parts.push('\n');
    else appendChildren(node, stack);
  }

  return parts.join('');
}

function addressLabel(node: MarkdownNode): boolean {
  if (node.type !== 'link' && node.type !== 'linkReference') return false;

  const label = renderedText(node.children, false);

  if (/^(?:https?:\/\/|www\.)\S+$/iu.test(label)) return true;

  return node.type === 'link' && label === node.url;
}

function appendChildren(node: MarkdownNode, stack: (MarkdownNode | string)[]): void {
  if (!('children' in node)) return;

  for (let index = node.children.length - 1; index >= 0; index -= 1) {
    stack.push(node.children[index]);
    // Ordered markers can be part of the visible date literal, rather than a text child.
    if (node.type === 'list' && node.ordered) stack.push(`${(node.start ?? 1) + index}. `);

    if (index > 0 && !inlineParents.has(node.type)) stack.push('\n');
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function fail(): never {
  throw createAIExecutionFailure('web_citation_unverified');
}
