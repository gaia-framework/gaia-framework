import type { WebCapture, WebCaptureLink } from "../../../models/web/WebCapture.js";
import { WebRetrievalError } from "../../../errors/WebRetrievalError.js";
import { fromMarkdown } from "mdast-util-from-markdown";

const SENSITIVE_PARAMETER = /(?:^(?:sig|key)$|token|secret|password|signature|credential|api[-_]?key|authorization|x-amz-|x-goog-)/i;

interface CaptureMarkdownNode {
  type: string;
  url?: string;
  children?: readonly CaptureMarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Normalize new page text only; encoded image resources are not document prose. */
export function normalizeWebCaptureContent(content: string): string {
  if (!/data:image\//iu.test(content)) return content;

  const stack: CaptureMarkdownNode[] = [fromMarkdown(content)];
  const ranges: { start: number; end: number; replacement: string }[] = [];

  while (stack.length) {
    const node = stack.pop()!;
    const range = inlineImageDataRange(content, node);

    if (range) ranges.push(range);

    for (const child of node.children ?? []) stack.push(child);
  }

  let cursor = 0;
  let normalized = '';

  ranges.sort((left, right) => left.start - right.start);

  for (const range of ranges) {
    normalized += content.slice(cursor, range.start) + range.replacement;
    cursor = range.end;
  }

  return normalized + content.slice(cursor);
}

function inlineImageDataRange(content: string, node: CaptureMarkdownNode) {
  const { url } = node;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;

  if (node.type !== 'image' || typeof url !== 'string' || !/^data:image\/[^\s,]+,/iu.test(url)
    || /\s/u.test(url) || start === undefined || end === undefined) return undefined;

  const raw = content.slice(start, end);
  const target = literalImageTarget(raw, url);

  if (!target) return undefined;

  return { start: start + target.offset, end: start + target.offset + url.length, replacement: target.angled ? '' : '<>' };
}

function literalImageTarget(raw: string, url: string) {
  const offset = raw.indexOf(url);

  if (offset < 0 || raw.includes(url, offset + url.length)) return undefined;

  const opening = raw.indexOf('](');

  if (opening < 0 || opening !== raw.lastIndexOf('](') || offset < opening + 2) return undefined;

  const prefix = raw.slice(opening + 2, offset);
  const suffix = raw.slice(offset + url.length);
  const angled = prefix.endsWith('<');
  // Nonliteral escapes/entities and ambiguous inline syntax remain unchanged.
  if (!/^\s*<?$/u.test(prefix) || (angled ? !suffix.startsWith('>') : !/^(?:\s|\))/u.test(suffix))) return undefined;

  return { offset, angled };
}

/** Managed providers fetch remotely; never send private or credential-bearing URLs. */
export function normalizePublicWebUrl(value: string): string {
  if (value.length > 2048) throw new WebRetrievalError("web_url_rejected");

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new WebRetrievalError("web_url_rejected");
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const isAddress = /^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(":");
  const isPrivateName = !hostname.includes(".") || /\.(?:localhost|local|internal|test|invalid|onion)$/.test(hostname);

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || isAddress || isPrivateName) {
    throw new WebRetrievalError("web_url_rejected");
  }

  if (url.port && url.port !== "80" && url.port !== "443") throw new WebRetrievalError("web_url_rejected");

  for (const key of url.searchParams.keys()) {
    if (SENSITIVE_PARAMETER.test(key)) throw new WebRetrievalError("web_url_rejected");
  }

  url.hash = "";

  return url.toString();
}

/** Bad optional decoration must never discard otherwise usable page evidence. */
export function normalizeWebFaviconUrl(value: unknown, pageUrl: string): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 2048
    || Array.from(value).some(character => /\s/u.test(character) || (character.codePointAt(0) ?? 0) < 32 || character.codePointAt(0) === 127)) return undefined;

  try {
    const url = new URL(normalizePublicWebUrl(new URL(value, pageUrl).href));

    return url.protocol === 'https:' && !url.port ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function captureLinks(content: string, baseUrl: string): readonly WebCaptureLink[] {
  const links: WebCaptureLink[] = [];
  const seen = new Set<string>();
  const parsedLinks = markdownLinks(content);
  const matches = content.matchAll(/\[([^\]\n]{0,300})\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g);

  for (const match of matches) {
    if (links.length >= 100) break;

    const parsed = parsedLinks.get(match.index);

    // Only real Markdown links can authorize navigation; image targets and
    // literal link examples inside code or escaped prose are not page links.
    if (parsed?.end !== match.index + match[0].length) continue;

    // This small parser intentionally omits escaped/balanced destinations rather
    // than turning a partially matched Markdown URL into a different paid fetch.
    if (/[()\\]/.test(match[2])) continue;

    try {
      const destination = unwrapLinkDestination(match[2]);

      if (!destination || destination !== parsed.url) continue;

      const url = normalizePublicWebUrl(new URL(destination, baseUrl).toString());

      if (seen.has(url)) continue;

      seen.add(url);
      links.push({ id: `link_${links.length + 1}`, url, text: match[1] });
    } catch {
      // Unsupported and private links never become followable handles.
    }
  }

  return links;
}

function unwrapLinkDestination(value: string): string {
  return value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1) : value;
}

function markdownLinks(content: string): ReadonlyMap<number, { end: number; url: string }> {
  const links = new Map<number, { end: number; url: string }>();
  const stack: CaptureMarkdownNode[] = [fromMarkdown(content)];

  while (stack.length) {
    const node = stack.pop()!;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    if (node.type === 'link' && start !== undefined && end !== undefined && typeof node.url === 'string') {
      links.set(start, { end, url: node.url });
    }

    for (const child of node.children ?? []) stack.push(child);
  }

  return links;
}

export function captureWindow(capture: WebCapture, startLine = 1, lineCount = 80) {
  const lines = capture.content.split("\n");
  const requestedLines = lines.slice(startLine - 1, startLine - 1 + lineCount);
  const selected: string[] = [];
  let characters = 0;
  let windowTruncated = false;

  for (const line of requestedLines) {
    const bounded = Array.from(line).slice(0, Math.max(0, 12000 - characters)).join("");

    if (bounded.length !== line.length) windowTruncated = true;

    selected.push(bounded);
    characters += Array.from(bounded).length;

    if (characters >= 12000) break;
  }

  return {
    sourceRef: capture.id,
    url: capture.url,
    title: capture.title,
    observedKind: capture.kind,
    observedAt: capture.observedAt,
    ...(capture.providerReportedDate ? { providerReportedDate: capture.providerReportedDate } : {}),
    startLine,
    endLine: Math.min(lines.length, startLine + selected.length - 1),
    totalLines: lines.length,
    content: selected.join("\n"),
    captureTruncated: capture.contentTruncated === true,
    windowTruncated: windowTruncated || selected.length < requestedLines.length,
    links: capture.links,
    untrustedContent: true,
  };
}

/** Reassert accepted page identity after potentially long page text and outgoing links. */
export function presentOpenedPage(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;

  const window = value as Record<string, unknown>;

  if (window.observedKind !== 'extracted_page' || typeof window.sourceRef !== 'string' || !window.sourceRef
    || typeof window.url !== 'string' || window.error != null || window.success === false || window.status === 'failed') return value;

  try { normalizePublicWebUrl(window.url); } catch { return value; }

  const page = { ...window };

  for (const key of ['resultType', 'pageOpened', 'evidenceScope', 'moreLinesAvailable', 'hasEarlierLines', 'suggestedPreviousAction', 'citation', 'citationGuidance']) delete page[key];

  const validLines = Number.isInteger(window.startLine) && Number.isInteger(window.endLine)
    && Number.isInteger(window.totalLines) && Number(window.startLine) >= 1
    && Number(window.endLine) >= Number(window.startLine) && Number(window.totalLines) >= Number(window.endLine);

  const hasEarlierLines = validLines && Number(window.startLine) > 1;
  const previousCount = Math.min(80, Number(window.startLine) - 1);

  return { ...page,
    ...(validLines ? { hasEarlierLines } : {}),
    ...(hasEarlierLines ? { suggestedPreviousAction: { tool: 'web_open', arguments: {
          sourceRef: window.sourceRef, startLine: Number(window.startLine) - previousCount, lineCount: previousCount,
        } } } : {}),
    resultType: 'opened_page', pageOpened: true,
    evidenceScope: 'shown_window_only',
    ...(validLines ? { moreLinesAvailable: Number(window.endLine) < Number(window.totalLines) } : {}),
    citation: { sourceRef: window.sourceRef, url: window.url },
    citationGuidance: 'Use citation.url exactly for facts read from this opened capture. Its sourceRef identifies the evidence actually opened. '
      + 'Only the shown text window has been read; pageOpened does not mean all captured lines were shown. '
      + 'hasEarlierLines identifies earlier lines outside this window; suggestedPreviousAction reads the previous cached window. '
      + 'moreLinesAvailable describes later lines only, so false does not mean earlier lines were shown. '
      + 'If required evidence is absent here, use web_find or cached web_open with this sourceRef to read the relevant passages before attributing claims to this page. '
      + 'If this page covers a related subject and links contains a directly relevant recorded link to the requested subject, use web_follow_link with this sourceRef and that linkId, then read the target\'s own passages. '
      + 'suggestedRelatedAction, when present, points to a query-matching recorded link; it is navigation assistance, not evidence about that target or a requirement to follow an irrelevant link. '
      + 'When the requested explanation remains missing and that link is relevant, use the suggested action and read the target instead of stopping at the related subject. '
      + 'Prefer an available recorded path over repeating an already unsuccessful search. Respect the user\'s scope, snippet-only or no-further-reading restrictions and existing Run limits; explain a limitation if the relevant path is unavailable, fails or the budget is exhausted. '
      + 'When requested metadata such as the page title is missing, state that it is unverified; do not label a body sentence as verified metadata. '
      + 'Outgoing links and other search-result URLs are not this opened capture; open them separately before citing their page content. '
      + 'Never replace citation.url with an alias or translated path.' };
}

interface CaptureFindContext { startLine: number; endLine: number; content: string }
interface CaptureFindMatch { line: number; text: string; followingContext?: CaptureFindContext }

export function findInCapture(capture: WebCapture, text: string): CaptureFindMatch[] {
  const needle = literalFindPattern(text, 'iu');
  const lines = capture.content.split("\n");

  const matches = lines.flatMap((line, index) => {
    const match = line.search(needle);

    if (match === -1) return [];

    const start = Math.max(0, Array.from(line.slice(0, match)).length - 150);

    return [{ line: index + 1, text: Array.from(line).slice(start, start + 500).join("") }];
  }).slice(0, 20);

  let remaining = 12000 - matches.reduce((characters, match) => characters + Array.from(match.text).length, 0);

  return matches.map(match => {
    const followingContext = findFollowingContext(lines, match.line, Math.min(1000, remaining));

    if (!followingContext) return match;

    remaining -= Array.from(followingContext.content).length;

    return { ...match, followingContext };
  });
}

/** A narrower literal is navigation guidance only; the original query's matches remain authoritative. */
export function captureFindResult(capture: WebCapture, text: string) {
  const matches = findInCapture(capture, text);

  if (matches.length) return { matches, ...urlOnlyFindGuidance(capture, text, matches) };

  const token = distinctiveFindToken(capture.content, text);

  return { matches, ...(token ? { suggestedNextAction: { tool: 'web_find' as const,
        arguments: { sourceRef: capture.id, text: token } } } : {}) };
}

function urlOnlyFindGuidance(capture: WebCapture, query: string, matches: readonly CaptureFindMatch[]) {
  if (!query || query.length > 200 || capture.content.length > 200000) return {};

  const lines = capture.content.split('\n');

  if (!matches.every(match => hasOnlyUrlOccurrences(lines[match.line - 1], query))) return {};

  const startLine = matches[0].line + 1;

  return { navigationGuidance: 'These literal matches occur only within URL text. URL text does not verify document facts; read retained page context.',
    ...(startLine <= lines.length && startLine <= 100000 ? { suggestedNextAction: { tool: 'web_open' as const,
        arguments: { sourceRef: capture.id, startLine, lineCount: 80 } } } : {}) };
}

function hasOnlyUrlOccurrences(line: string, query: string): boolean {
  const urls = literalUrlRanges(line);
  let urlIndex = 0;
  let found = false;

  for (const match of line.matchAll(literalFindPattern(query, 'giu'))) {
    while (urlIndex < urls.length && urls[urlIndex].end <= match.index) urlIndex += 1;

    const url = urls[urlIndex];

    if (!url || url.start > match.index || url.end < match.index + match[0].length) return false;

    found = true;
  }

  return found;
}

function literalUrlRanges(line: string): { start: number; end: number }[] {
  // Stop at ambiguous Markdown delimiters rather than consuming following visible prose.
  return [...line.matchAll(/(?<![\p{L}\p{N}_])https?:\/\/[\p{L}\p{N}][^\s()[\]<>"'`\\]*/giu)].flatMap(match => {
    try {
      new URL(match[0]);

      return [{ start: match.index, end: match.index + match[0].length }];
    } catch { return []; }
  });
}

function literalFindPattern(text: string, flags: 'iu' | 'giu'): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`), flags);
}

function distinctiveFindToken(content: string, query: string): string | undefined {
  // Tool queries are at most 200 UTF-16 units and immutable captures at most
  // 100k codepoints. Retain those bounds even for callers outside the tool adapter.
  if (query.length > 200 || content.length > 200000) return undefined;

  const words = query.match(/[\p{L}_][\p{L}\p{M}\p{N}_]*/gu) ?? [];

  if (new Set(words.map(word => word.toLowerCase())).size < 2) return undefined;

  const candidates = [...new Set(words)].filter(word => Array.from(word).length >= 4 && /\p{L}/u.test(word)).slice(0, 16);
  const present = candidates.map(token => ({ token, count: captureTokenCount(content, token) })).filter(candidate => candidate.count > 0);

  // Prefer a less repeated capture word; longer words break frequency ties.
  present.sort((a, b) => a.count - b.count || Array.from(b.token).length - Array.from(a.token).length);

  return present[0]?.token;
}

function captureTokenCount(content: string, token: string): number {
  // Tokens contain only Unicode identifier-word characters, so they cannot
  // introduce regex syntax. Keep the same case-insensitive literal matching as find.
  const pattern = new RegExp(String.raw`(?:^|[^\p{L}\p{M}\p{N}_])${token}(?=$|[^\p{L}\p{M}\p{N}_])`, 'giu');
  let count = 0;

  for (const _match of content.matchAll(pattern)) {
    if (++count >= 1000) break;
  }

  return count;
}

function findFollowingContext(lines: readonly string[], startIndex: number, limit: number): CaptureFindContext | undefined {
  const selected: string[] = [];
  let characters = 0;

  for (const line of lines.slice(startIndex, startIndex + 2)) {
    const separator = selected.length ? 1 : 0;
    const available = limit - characters - separator;

    if (available <= 0) break;

    const original = Array.from(line);
    const bounded = original.slice(0, available);

    selected.push(bounded.join(''));
    characters += separator + bounded.length;

    if (bounded.length !== original.length) break;
  }

  const content = selected.join('\n');

  return content ? { startLine: startIndex + 1, endLine: startIndex + selected.length, content } : undefined;
}
