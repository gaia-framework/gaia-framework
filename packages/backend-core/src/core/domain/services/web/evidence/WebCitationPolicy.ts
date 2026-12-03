import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { normalizePublicWebUrl } from '../retrieval/WebCapturePolicy.js';

type MarkdownRoot = ReturnType<typeof fromMarkdown>;
type MarkdownNode = MarkdownRoot | MarkdownRoot['children'][number];

interface MarkdownDocument {
  source: string;
  root: MarkdownRoot;
  definitions: Map<string, string>;
  footnotes: Map<string, MarkdownNode>;
}

const words = new Intl.Segmenter('und', { granularity: 'word' });

/** Diagnostic counts of displayed Markdown text, never inferred user limits or source evidence. */
export function webAnswerWordCounts(markdown: string): { whitespaceWords: number; unicodeWords: number } {
  const document = parseMarkdown(markdown);
  const body = { ...document.root, children: document.root.children.filter(node => node.type !== 'footnoteDefinition') };
  const parts = [renderedText(body)];
  const visited = new Set<string>();

  for (const node of visibleNodes(document, document.root)) {
    if (node.type !== 'footnoteReference' || visited.has(node.identifier)) continue;

    visited.add(node.identifier);

    const note = document.footnotes.get(node.identifier);

    if (note) parts.push(renderedText(note));
  }

  const text = parts.join('\n');

  return {
    whitespaceWords: (text.match(/\S+/gu) ?? []).filter(word => /[\p{L}\p{N}]/u.test(word)).length,
    unicodeWords: [...words.segment(text)].filter(word => word.isWordLike).length,
  };
}

/** Markdown/GFM association: code, images and unused definitions are not citations. */
export function extractCitedWebUrls(markdown: string, aliases?: ReadonlyMap<string, string>): Set<string> {
  const document = parseMarkdown(markdown);

  return collectWebUrls(document, document.root, aliases);
}

/** Resolve citations inside a half-open UTF-16 range using the complete answer's definitions. */
export function extractCitedWebUrlsInRange(markdown: string, start: number, end: number, aliases?: ReadonlyMap<string, string>): Set<string> {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > markdown.length) {
    throw new RangeError('Invalid Markdown citation range');
  }

  if (start === end) return new Set();

  const document = parseMarkdown(markdown);

  return collectWebUrlsInRange(document, start, end, aliases);
}

function collectWebUrlsInRange(document: MarkdownDocument, start: number, end: number, aliases?: ReadonlyMap<string, string>): Set<string> {
  const urls = new Set<string>();
  const stack: MarkdownNode[] = [document.root];

  while (stack.length) {
    const node = stack.pop()!;
    const span = sourceSpan(node);

    if (!span || span.end <= start || span.start >= end) continue;
    // Definitions contribute only through a reference at its actual citation site.
    if (node.type === 'definition' || node.type === 'footnoteDefinition') continue;

    if (span.start >= start && span.end <= end) {
      for (const url of collectWebUrls(document, node, aliases)) urls.add(url);
    } else pushChildren(stack, node);
  }

  return urls;
}

/** Render only already witnessed bare citations; this does not grant source authority. */
export function renderWitnessedWebLinks(markdown: string, witnessedUrls: ReadonlySet<string>, aliases?: ReadonlyMap<string, string>): string {
  if (!witnessedUrls.size) return markdown;

  const document = parseMarkdown(markdown);
  const nodes = [...visibleNodes(document, document.root)];
  // Inline HTML has no paired-element tree in MDAST. Preserve its whole inline
  // container conservatively rather than modifying text inside raw HTML tags.
  const htmlRanges = nodes.filter(node => ['paragraph', 'heading', 'tableCell'].includes(node.type) && containsHtml(node))
    .flatMap(node => sourceSpan(node) ?? []);
  const replacements = new Map<string, SourceReplacement>();

  for (const node of nodes) {
    const span = witnessedBareLink(node, markdown, witnessedUrls);

    if (!span || htmlRanges.some(range => span.start >= range.start && span.end <= range.end)) continue;

    replacements.set(`${span.start}:${span.end}`, { ...span, value: `<${markdown.slice(span.start, span.end)}>` });
  }

  for (const replacement of aliasCitations(document, document.root, aliases)) {
    if (witnessedUrls.has(normalizePublicWebUrl(replacement.url))) {
      replacements.set(`${replacement.start}:${replacement.end}`, replacement);
    }
  }

  const parts: string[] = [];
  let cursor = markdown.length;

  for (const span of [...replacements.values()].sort((a, b) => b.start - a.start)) {
    if (span.end > cursor) continue;

    parts.push(markdown.slice(span.end, cursor), span.value);
    cursor = span.start;
  }

  parts.push(markdown.slice(0, cursor));
  parts.reverse();

  return parts.join('');
}

interface SourceSpan { start: number; end: number }
interface SourceReplacement extends SourceSpan { value: string }
interface AliasCitation extends SourceReplacement { url: string }

/** Exact handle syntax is formatting only; callers supply already validated witness aliases. */
function* aliasCitations(document: MarkdownDocument, root: MarkdownNode, aliases?: ReadonlyMap<string, string>): Generator<AliasCitation> {
  if (!aliases?.size) return;

  const nodes = [...visibleNodes(document, document.root)];
  const htmlRanges = nodes.filter(node => ['paragraph', 'heading', 'tableCell'].includes(node.type) && containsHtml(node))
    .flatMap(node => sourceSpan(node) ?? []);
  const labelRanges = nodes.filter(node => ['link', 'linkReference'].includes(node.type)).flatMap(node => sourceSpan(node) ?? []);

  for (const node of visibleNodes(document, root)) {
    const span = sourceSpan(node);

    if (!span || htmlRanges.some(range => span.start >= range.start && span.end <= range.end)) continue;

    if (node.type === 'link') {
      const citation = linkedAliasCitation(node, span, document.source, aliases);

      if (citation) yield citation;
    } else if (node.type === 'text' && !labelRanges.some(range => span.start >= range.start && span.end <= range.end)) {
      yield* bareAliasCitations(document.source.slice(span.start, span.end), span.start, aliases);
    }
  }
}

function linkedAliasCitation(node: Extract<MarkdownNode, { type: 'link' }>, span: SourceSpan,
  source: string, aliases: ReadonlyMap<string, string>): AliasCitation | undefined {
  const url = witnessedAlias(node.url, aliases);

  if (!url) return undefined;

  const literal = source.slice(span.start, span.end);
  const boundary = literal.indexOf('](');
  // Preserve decoded/escaped targets and ambiguous nested label/title syntax.
  if (boundary < 0 || boundary !== literal.lastIndexOf('](')) return undefined;

  const start = boundary + 2;
  const target = literal[start] === '<' ? `<${node.url}>` : node.url;

  if (!literal.startsWith(target, start) || !/[\s)]/u.test(literal[start + target.length] ?? '')) return undefined;

  return { start: span.start + start, end: span.start + start + target.length, value: `<${url}>`, url };
}

function* bareAliasCitations(literal: string, start: number, aliases: ReadonlyMap<string, string>): Generator<AliasCitation> {
  for (const match of literal.matchAll(/\[([^\r\n[\]]{1,200})\]/gu)) {
    if (trailingBackslashes(literal, match.index) % 2 || ['!', '['].includes(literal[match.index - 1])
      || ['[', ']', '('].includes(literal[match.index + match[0].length])) continue;

    const url = witnessedAlias(match[1], aliases);

    if (!url) continue;

    yield { start: start + match.index, end: start + match.index + match[0].length,
      value: `[${new URL(url).hostname}](<${url}>)`, url };
  }
}

function trailingBackslashes(text: string, end: number): number {
  let count = 0;

  for (let index = end - 1; index >= 0 && text[index] === '\\'; index -= 1) count += 1;

  return count;
}

function witnessedAlias(handle: string, aliases: ReadonlyMap<string, string>): string | undefined {
  // An ordinary URL is never reinterpreted as a handle, even if supplied as an alias key.
  if (/^https?:/iu.test(handle)) return undefined;

  const url = aliases.get(handle);

  if (!url || !safeBareLiteral(url)) return undefined;

  try {
    normalizePublicWebUrl(url);

    return url;
  } catch { return undefined; }
}

function sourceSpan(node: MarkdownNode): SourceSpan | undefined {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;

  return typeof start === 'number' && typeof end === 'number' && Number.isSafeInteger(start) && Number.isSafeInteger(end)
    && start >= 0 && end > start ? { start, end } : undefined;
}

function containsHtml(root: MarkdownNode): boolean {
  const stack = [root];

  while (stack.length) {
    const node = stack.pop()!;

    if (node.type === 'html') return true;

    pushChildren(stack, node);
  }

  return false;
}

function witnessedBareLink(node: MarkdownNode, markdown: string, witnessedUrls: ReadonlySet<string>): SourceSpan | undefined {
  if (node.type !== 'link' || node.title != null || node.children.length !== 1) return undefined;

  const span = sourceSpan(node);

  if (!span || span.end > markdown.length) return undefined;

  const literal = markdown.slice(span.start, span.end);
  const label = node.children[0];

  // Only a GFM bare link has the literal destination as its complete source
  // span and text. Existing Markdown, references and angle autolinks stay put.
  if (literal !== node.url || label.type !== 'text' || label.value !== literal || !safeBareLiteral(literal)
    || markdown[span.end] === '&') return undefined;

  try {
    return witnessedUrls.has(normalizePublicWebUrl(node.url)) ? span : undefined;
  } catch {
    return undefined;
  }
}

function safeBareLiteral(literal: string): boolean {
  const scheme = literal.toLowerCase();

  return literal.length <= 2048 && (scheme.startsWith('https://') || scheme.startsWith('http://'))
    && !/[\s\\<>`]/u.test(literal) && !/%(?![\da-f]{2})/iu.test(literal)
    && !Array.from(literal).some(character => character.codePointAt(0)! < 32 || character.codePointAt(0) === 127);
}

/** Explicit context references may be code examples; this does not establish source provenance. */
export function extractReferencedWebUrls(text: string): Set<string> {
  const document = parseMarkdown(text);
  const urls = collectWebUrls(document, document.root);

  for (const node of visibleNodes(document, document.root)) {
    if (node.type !== 'code' && node.type !== 'inlineCode') continue;

    for (const url of extractCitedWebUrls(node.value)) urls.add(url);
  }

  return urls;
}

/** A caller-supplied attribution checks prose quotes even when their paragraph has no citation URL. */
export function findUnobservedAttributedWebQuotes(markdown: string, sourceEvidence: readonly string[], range?: SourceSpan): string[] {
  return createAttributedWebQuotationInspector(markdown)(sourceEvidence, range);
}

/** One selected answer shares its parsed references across all independently witnessed blocks. */
export function createAttributedWebQuotationInspector(markdown: string): (sourceEvidence: readonly string[], range?: SourceSpan) => string[] {
  const document = parseMarkdown(markdown);

  return (sourceEvidence, range) => unobservedAttributedQuotations(document, sourceEvidence, range);
}

function unobservedAttributedQuotations(document: MarkdownDocument, sourceEvidence: readonly string[], range?: SourceSpan): string[] {
  const quotations: ProseQuotation[] = [];
  const stack: MarkdownNode[] = [range ? quotationRangeRoot(document, range) : document.root];
  // A selected definition block can become visible through a reference in another block.
  while (stack.length) {
    const node = stack.pop()!;
    const blockquote = sourceCitedBlockquote(document, node);

    if (blockquote.length) {
      quotations.push(...blockquote);

      continue;
    }

    quotations.push(...substantialProseQuotes(node));
    pushChildren(stack, node);
  }

  if (!quotations.length) return [];

  const sources = sourceEvidence.map(normalizeQuotation);

  return [...new Set(quotations.filter(quotation => !quotation.closed || !observedQuotation(quotation.text, sources)).map(quotation => quotation.text))];
}

/** Keep full-answer reference resolution while checking only the prose assigned to this evidence block. */
function quotationRangeRoot(document: MarkdownDocument, range: SourceSpan): MarkdownNode {
  if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end)
    || range.start < 0 || range.end < range.start || range.end > document.source.length) throw new RangeError('Invalid Markdown quotation range');

  const selected = new Map<MarkdownNode, MarkdownNode>();
  const pending: { node: MarkdownNode; visited: boolean }[] = [{ node: document.root, visited: false }];

  while (pending.length) {
    const { node, visited } = pending.pop()!;

    if (!visited && 'children' in node) {
      pending.push({ node, visited: true });

      for (const child of node.children) pending.push({ node: child, visited: false });

      continue;
    }

    const fragment = quotationFragmentNode(document, node, range, selected);

    if (fragment) selected.set(node, fragment);
  }

  return selected.get(document.root) ?? { type: 'root', children: [] };
}

function quotationFragmentNode(document: MarkdownDocument, node: MarkdownNode, range: SourceSpan,
  selected: ReadonlyMap<MarkdownNode, MarkdownNode>): MarkdownNode | undefined {
  const span = sourceSpan(node);

  if (!span || span.end <= range.start || span.start >= range.end) return undefined;

  if (span.start >= range.start && span.end <= range.end) return node;

  if ('children' in node) return { ...node, children: node.children.flatMap(child => selected.get(child) ?? []) } as MarkdownNode;

  if (node.type !== 'text') return undefined;

  const text = document.source.slice(Math.max(span.start, range.start), Math.min(span.end, range.end));

  return { ...node, value: renderedText(parseMarkdown(text).root) };
}

/** Check substantial quotations only in paragraphs citing recorded sources; this is not semantic attribution. */
export function findUnobservedWebQuotes(markdown: string, evidence: readonly string[], recordedSourceUrls: ReadonlySet<string>, evidenceByUrl?: ReadonlyMap<string, readonly string[]>): string[] {
  const document = parseMarkdown(markdown);
  const passages = sourceCitedPassages(document, recordedSourceUrls);

  // Ordinary answers do not need to parse potentially large captured bodies.
  if (!passages.length) return [];

  const normalizedEvidence = evidence.map(normalizeQuotation);
  const normalizedSources = new Map<string, string[]>();

  const sourcesFor = (url: string): string[] => {
    if (!normalizedSources.has(url)) normalizedSources.set(url, (evidenceByUrl?.get(url) ?? []).map(normalizeQuotation));

    return normalizedSources.get(url)!;
  };

  return [...new Set(passages.filter(passage => {
    const sources = evidenceByUrl ? [...normalizedEvidence, ...passage.urls.flatMap(sourcesFor)] : normalizedEvidence;

    return !passage.closed || !observedQuotation(passage.text, sources);
  }).map(passage => passage.text))];
}

function sourceCitedPassages(document: MarkdownDocument, recordedSourceUrls: ReadonlySet<string>) {
  const passages: (ProseQuotation & { urls: string[] })[] = [];
  const checkedBlockquoteNodes = new Set<MarkdownNode>();

  for (const node of visibleNodes(document, document.root)) {
    if (checkedBlockquoteNodes.has(node)) continue;

    const blockquote = sourceCitedBlockquote(document, node, recordedSourceUrls);

    if (blockquote.length) {
      appendSourceQuotations(passages, blockquote, [...collectWebUrls(document, node)].filter(url => recordedSourceUrls.has(url)));

      for (const child of visibleNodes(document, node)) checkedBlockquoteNodes.add(child);

      continue;
    }

    if (node.type !== 'paragraph' && node.type !== 'heading' && node.type !== 'tableCell') continue;

    const urls = [...collectWebUrls(document, node)].filter(url => recordedSourceUrls.has(url));

    if (!urls.length) continue;

    appendSourceQuotations(passages, substantialProseQuotes(node), urls);
  }

  return passages;
}

function appendSourceQuotations(passages: (ProseQuotation & { urls: string[] })[], quotations: readonly ProseQuotation[], urls: string[]): void {
  for (const quotation of quotations) passages.push({ ...quotation, urls });
}

interface ProseQuotation { text: string; closed: boolean }

/** Uncited blockquotes can be answer formatting; recorded links attribute their visible prose. */
function sourceCitedBlockquote(document: MarkdownDocument, node: MarkdownNode, recordedSourceUrls?: ReadonlySet<string>): ProseQuotation[] {
  if (node.type !== 'blockquote') return [];

  if (![...collectWebUrls(document, node)].some(url => !recordedSourceUrls || recordedSourceUrls.has(url))) return [];

  const citations = new Set<MarkdownNode>();
  const precedingProse: string[] = [];

  for (const paragraph of visibleNodes(document, node)) {
    if (paragraph.type !== 'paragraph') continue;

    for (const citation of paragraphSourceCitations(document, paragraph, recordedSourceUrls, precedingProse.join('\n'))) citations.add(citation);

    if (!citations.has(paragraph)) precedingProse.push(renderedText(paragraph, true, child => citations.has(child)).trim());
  }

  const prose = [...visibleNodes(document, node)].filter(child => !citations.has(child)
    && (child.type === 'paragraph' || child.type === 'heading' || child.type === 'tableCell'));
  const rendered = prose.map(child => unwrapQuotation(renderedText(child, true, part => citations.has(part)).trim())).join('\n').trim();
  const text = unwrapQuotation(rendered);

  if (text.length <= 40) return [];

  return [{ text, closed: true }];
}

function paragraphSourceCitations(document: MarkdownDocument, paragraph: MarkdownNode, recordedSourceUrls: ReadonlySet<string> | undefined,
  precedingProse: string): Set<MarkdownNode> {
  const citations = new Set<MarkdownNode>();

  if (paragraph.type !== 'paragraph') return citations;

  const suffix: MarkdownNode[] = [];

  for (let index = paragraph.children.length - 1; index >= 0; index -= 1) {
    const child = paragraph.children[index];

    if (child.type === 'text' && /^[\s.,;:!?–—()[\]{}-]*$/u.test(child.value)) {
      suffix.push(child);

      continue;
    }

    if (child.type !== 'link' && child.type !== 'linkReference') break;

    if (![...collectWebUrls(document, child)].some(url => !recordedSourceUrls || recordedSourceUrls.has(url))) break;

    citations.add(child);

    for (const ending of suffix) citations.add(ending);
  }

  if (citations.size && explicitCitationFooter(paragraph, citations, precedingProse)) return new Set([paragraph]);

  return citationMarkers(document, paragraph, citations);
}

const citationLabel = /^(?:sources?|references?|documentation|docs|quellen?|fuentes?|références?|fontes?)$/iu;

/** Arbitrary linked titles need an explicit attribution prefix; their words may otherwise be quoted prose. */
function explicitCitationFooter(paragraph: MarkdownNode, citations: ReadonlySet<MarkdownNode>, precedingProse: string): boolean {
  const remainder = renderedText(paragraph, true, child => citations.has(child)).trim();
  const label = /^([^:]+):[\s\p{P}]*$/u.exec(remainder)?.[1].trim();

  // A separate link-only attribution lies outside an explicitly closed quote, regardless of its page title.
  return (label !== undefined && citationLabel.test(label))
    || (/^[\s\p{P}]*$/u.test(remainder) && unwrapQuotation(precedingProse) !== precedingProse);
}

function citationMarkers(document: MarkdownDocument, paragraph: MarkdownNode, candidates: ReadonlySet<MarkdownNode>): Set<MarkdownNode> {
  const omitted = new Set<MarkdownNode>();

  if (!('children' in paragraph)) return omitted;

  let prefix = '';
  let previous: MarkdownNode | undefined;

  for (const child of paragraph.children) {
    const marker = candidates.has(child) && (child.type === 'text'
      ? previous !== undefined && omitted.has(previous)
      : isCitationBoundary(prefix) && isCitationMarker(document, child));

    if (marker) omitted.add(child);

    if (!omitted.has(child)) prefix += renderedText(child, true);

    previous = child;
  }

  if (omitted.size && /^[\s\p{P}]*$/u.test(renderedText(paragraph, true, child => omitted.has(child)))) omitted.add(paragraph);

  return omitted;
}

function isCitationBoundary(prefix: string): boolean {
  return !prefix.trim() || /[.!?…»”"“)]\s*$/u.test(prefix) || /^[\s\p{P}]*$/u.test(prefix);
}

function isCitationMarker(document: MarkdownDocument, node: MarkdownNode): boolean {
  const label = renderedText(node, true).trim();

  if (citationLabel.test(label) || /^\d{1,4}$/u.test(label)) return true;

  return [...collectWebUrls(document, node)].some(url => label === url || label === new URL(url).hostname);
}

/** Check all inner words, whether one matching wrapper encloses a paragraph or a whole multi-paragraph block. */
function unwrapQuotation(text: string): string {
  const closing = text.at(-1) ?? '';
  const paired = closing !== '\n' && quotationOpenersByBoundary.get(closing)?.includes(text[0]);

  return paired ? text.slice(1, -1).trim() : text;
}

function substantialProseQuotes(node: MarkdownNode): ProseQuotation[] {
  if (node.type !== 'paragraph' && node.type !== 'heading' && node.type !== 'tableCell') return [];

  const text = renderedText(node, true);
  const paired = pairedProseQuotes(text);
  // Only a substantial German opener left at the paragraph end is malformed;
  // a quotation wrapping a soft line break may close later in the same paragraph.
  const unclosed = [...text.matchAll(/„([^„“”\n]{40,})$/gu)].map(match => ({ text: match[1], closed: false }));

  return [...paired, ...unclosed];
}

const quotationOpenersByBoundary = new Map<string, readonly string[]>([
  ['“', ['„']], ['”', ['„', '“']], ['"', ['"']], ['»', ['«']], ['\n', ['„', '“', '"', '«']],
]);

/** Precompute the first closing boundary so repeated openers cannot rescan suffixes or hide outer text. */
function pairedProseQuotes(text: string): ProseQuotation[] {
  const boundaries = new Map<string, number>();
  const ranges: SourceSpan[] = [];

  for (let index = text.length - 1; index >= 0; index -= 1) {
    const mark = text[index];
    const end = boundaries.get(mark);

    if (end !== undefined && end - index > 40 && text[end] !== '\n') ranges.push({ start: index, end });

    for (const opener of quotationOpenersByBoundary.get(mark) ?? []) boundaries.set(opener, index);
  }

  const quotations: ProseQuotation[] = [];
  let cursor = 0;

  ranges.reverse();

  for (const range of ranges) {
    if (range.start < cursor) continue;

    quotations.push({ text: text.slice(range.start + 1, range.end), closed: true });
    cursor = range.end + 1;
  }

  return quotations;
}

function observedQuotation(text: string, normalizedSources: readonly string[]): boolean {
  const quotation = normalizeQuotation(text).replace(/^(?:…|\.{3})/u, '').trimStart()
    .replace(/(?:…|\.{3})$/u, '').trimEnd();
  const styledCore = /[^.,!?][.,]$/u.test(quotation) ? quotation.slice(0, -1) : undefined;

  return normalizedSources.some(source => source.includes(quotation)
    || (styledCore !== undefined && observedStylisticQuotation(styledCore, source)));
}

/** A terminal comma or period may be editorial; never consume a word, number or question/exclamation continuation. */
function observedStylisticQuotation(core: string, source: string): boolean {
  let offset = source.indexOf(core);

  while (offset !== -1) {
    const next = source.slice(offset + core.length, offset + core.length + 3);

    if (!/^(?:[\p{L}\p{N}\p{M}_?!]|[.,]\p{N})/u.test(next)) return true;

    offset = source.indexOf(core, offset + 1);
  }

  return false;
}

function parseMarkdown(markdown: string): MarkdownDocument {
  const root = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const definitions = new Map<string, string>();
  const footnotes = new Map<string, MarkdownNode>();
  const stack: MarkdownNode[] = [root];

  while (stack.length) {
    const node = stack.pop()!;

    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);

    if (node.type === 'footnoteDefinition' && !footnotes.has(node.identifier)) footnotes.set(node.identifier, node);

    pushChildren(stack, node);
  }

  return { source: markdown, root, definitions, footnotes };
}

function* visibleNodes(document: MarkdownDocument, root: MarkdownNode): Generator<MarkdownNode> {
  const stack: MarkdownNode[] = [root];
  const visitedFootnotes = new Set<string>();

  while (stack.length) {
    const node = stack.pop()!;

    if (node.type === 'definition' || node.type === 'footnoteDefinition') continue;

    yield node;

    if (node.type === 'footnoteReference' && !visitedFootnotes.has(node.identifier)) {
      visitedFootnotes.add(node.identifier);

      const footnote = document.footnotes.get(node.identifier);

      if (footnote) pushChildren(stack, footnote);
    }

    pushChildren(stack, node);
  }
}

function pushChildren(stack: MarkdownNode[], node: MarkdownNode): void {
  if ('children' in node) {
    for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
  }
}

function collectWebUrls(document: MarkdownDocument, root: MarkdownNode, aliases?: ReadonlyMap<string, string>): Set<string> {
  const urls = new Set<string>();

  for (const node of visibleNodes(document, root)) {
    let value: string | undefined;

    if (node.type === 'link') value = node.url;
    else if (node.type === 'linkReference') value = document.definitions.get(node.identifier);

    if (!value) continue;

    try {
      urls.add(normalizePublicWebUrl(value));
    } catch {
      // Unsupported links never become citations.
    }
  }

  for (const citation of aliasCitations(document, root, aliases)) urls.add(normalizePublicWebUrl(citation.url));

  return urls;
}

function normalizeQuotation(text: string): string {
  return renderedText(parseMarkdown(text).root).normalize('NFC')
    .replace(/[‘’„“”"«»]/gu, "'").replace(/\s+/gu, ' ').trim();
}

const inlineParents = new Set(['paragraph', 'heading', 'link', 'linkReference', 'emphasis', 'strong', 'delete', 'tableCell']);

function renderedText(root: MarkdownNode, ignoreCodeQuotes = false, omit?: (node: MarkdownNode) => boolean): string {
  const parts: string[] = [];
  const stack: (MarkdownNode | string)[] = [root];

  while (stack.length) {
    const node = stack.pop()!;

    if (typeof node === 'string') {
      parts.push(node);
    } else if (node.type === 'html' || omit?.(node)) {
      continue;
    } else if ('value' in node) {
      // Code's own quote marks cannot open a source quotation, but its words
      // still belong to an enclosing quotation (for example: use `"hello"`).
      parts.push(ignoreCodeQuotes && node.type === 'inlineCode' ? node.value.replace(/[„“”"«»]/gu, "'") : node.value);
    } else if (node.type === 'break') {
      parts.push('\n');
    } else if ('children' in node) {
      pushRenderedChildren(stack, node.children, !inlineParents.has(node.type));
    }
  }

  return parts.join('');
}

function pushRenderedChildren(stack: (MarkdownNode | string)[], children: readonly MarkdownNode[], separated: boolean): void {
  for (let index = children.length - 1; index >= 0; index -= 1) {
    stack.push(children[index]);

    if (index > 0 && separated) stack.push('\n');
  }
}
