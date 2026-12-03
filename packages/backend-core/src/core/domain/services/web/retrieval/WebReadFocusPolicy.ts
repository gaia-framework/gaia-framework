import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';

type MarkdownRoot = ReturnType<typeof fromMarkdown>;
type MarkdownNode = MarkdownRoot | MarkdownRoot['children'][number];
interface ReadableLine {
  terms: Set<string>;
  bodyTerms: Set<string>;
  codeTerms: Set<string>;
  headingTerms: Set<string>;
  definitionTerms: Set<string>;
  definitionStart?: number;
  definitionEnd?: number;
}

const segmenter = new Intl.Segmenter('und', { granularity: 'word' });

/** Lexical read selection only: the returned physical window still determines all shown evidence. */
export function selectWebReadStart(content: string, focus?: string, lineCount = 80): number {
  if (!focus?.trim()) return 1;

  const terms = focusTerms(focus);
  const bounded = Array.from(content).slice(0, 100000).join('');
  const physicalLines = bounded.split('\n');
  const count = Number.isFinite(lineCount) ? Math.max(1, Math.min(120, Math.floor(lineCount))) : 80;

  if (!terms.length || (physicalLines.length <= count && Array.from(bounded).length <= 12000)) return 1;

  const lines = readableLines(bounded, physicalLines);
  let bestScore = 0;
  let regionStart = 0;
  const span = Math.min(4, count);

  for (let index = 0; index < lines.length; index += 1) {
    const score = passageScore(lines.slice(index, index + span), terms);

    if (score > bestScore) {
      bestScore = score;
      regionStart = index;
    }
  }

  if (!bestScore) return 1;

  let anchor = regionStart;

  for (let index = regionStart + 1; index < Math.min(lines.length, regionStart + span); index += 1) {
    if (passageScore([lines[index]], terms) > passageScore([lines[anchor]], terms)) anchor = index;
  }

  const required = definitionRange(lines.slice(regionStart, regionStart + span), physicalLines, terms, anchor, count);

  // Keep title/byline context when the selected explanation already fits the initial window.
  if (required.end < count && rangeCharacters(physicalLines, 0, required.end) <= 12000) return 1;

  // Lookbehind must leave both the line and character allowance for the selected physical span.
  return required.start > 0 && count >= 3 && required.end - required.start + 2 <= count
    && rangeCharacters(physicalLines, required.start - 1, required.end) <= 12000 ? required.start : required.start + 1;
}

function definitionRange(lines: readonly ReadableLine[], physicalLines: readonly string[], terms: readonly string[], anchor: number, count: number) {
  let start = anchor;
  let end = anchor;
  let paired = false;

  for (const line of lines) {
    if (line.definitionStart === undefined || line.definitionEnd === undefined
      || !terms.some(term => line.definitionTerms.has(term))) continue;

    const candidateStart = Math.min(start, line.definitionStart);
    const candidateEnd = Math.max(end, line.definitionEnd);

    if (candidateEnd - candidateStart + 1 > count || rangeCharacters(physicalLines, candidateStart, candidateEnd) > 12000) continue;

    start = candidateStart;
    end = candidateEnd;
    paired = true;
  }

  return { start, end: paired ? end : Math.min(physicalLines.length - 1, anchor + Math.min(1, count - 1)) };
}

function rangeCharacters(lines: readonly string[], start: number, end: number): number {
  return Array.from(lines.slice(start, end + 1).join('\n')).length;
}

/** Order existing recorded handles by their visible labels; this conveys no target-page evidence. */
export function orderWebReadLinks<T extends { id: string; text?: string }>(links: readonly T[], focus?: string): T[] {
  const terms = focusTerms(focus);

  if (!terms.length) return [...links];

  const labels = links.map(link => new Set(labelWords(link.text)));
  const weights = new Map(terms.map(term => [term, Math.log(1 + links.length / (1 + labels.filter(label => label.has(term)).length))]));

  return links.map((link, index) => ({ link, index,
    score: terms.reduce((score, term) => score + (labels[index].has(term) ? weights.get(term)! : 0), 0) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(item => item.link);
}

/** Suggest one existing navigation handle without reading or certifying its target. */
export function selectWebReadLink<T extends { id: string; url: string; text?: string }>(links: readonly T[], sourceUrl: string, focus?: string): T | undefined {
  const terms = new Set(focusTerms(focus));

  if (!terms.size) return undefined;

  const sourceDocument = sourceUrl.split('#', 1)[0];

  return orderWebReadLinks(links, focus).find(link => link.url.split('#', 1)[0] !== sourceDocument
    && labelWords(link.text).some(term => terms.has(term)));
}

function passageScore(lines: readonly ReadableLine[], terms: readonly string[]): number {
  let score = 0;
  const proseHeadingTerms = new Set(lines.filter(line => line.bodyTerms.size > 0 && terms
    .some(term => line.bodyTerms.has(term) || line.codeTerms.has(term))).flatMap(line => [...line.headingTerms]));

  for (const term of terms) {
    if (lines.some(line => line.bodyTerms.has(term) || line.definitionTerms.has(term)) || proseHeadingTerms.has(term)) score += 1;
    else if (lines.some(line => line.codeTerms.has(term))) score += 0.5;
    else if (lines.some(line => line.terms.has(term))) score += 0.25;
  }

  return score;
}

function readableLines(markdown: string, physicalLines: readonly string[]): ReadableLine[] {
  const lines: ReadableLine[] = physicalLines.map(() => ({ terms: new Set<string>(), bodyTerms: new Set<string>(),
    codeTerms: new Set<string>(), headingTerms: new Set<string>(), definitionTerms: new Set<string>() }));
  const root = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const headings = new Map<number, Set<string>>();
  const stack: { node: MarkdownNode; navigation: boolean; heading?: Set<string> }[] = [{ node: root, navigation: false }];

  while (stack.length) {
    const { node, navigation, heading: parentHeading } = stack.pop()!;

    if (['html', 'image', 'imageReference', 'definition', 'footnoteDefinition'].includes(node.type)) continue;

    const heading = node.type === 'heading' ? startHeading(headings, node.depth) : parentHeading;
    const isNavigation = navigation || ['heading', 'link', 'linkReference'].includes(node.type);

    if ((node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') && node.position) {
      const sourceStart = physicalLines[node.position.start.line - 1].slice(node.position.start.column - 1);
      const fenced = node.type === 'code' && /^\s{0,3}(?:`{3,}|~{3,})/u.test(sourceStart);
      const start = node.position.start.line - 1 + Number(fenced);
      const end = node.position.end.line - 1;

      node.value.split('\n').forEach((text, offset) => {
        const line = lines[Math.min(start + offset, end)];
        const tokens = words(text);

        if (!line) return;

        for (const token of tokens) {
          line.terms.add(token);
          heading?.add(token);

          if (isNavigation) continue;

          if (node.type === 'text') line.bodyTerms.add(token);
          else line.codeTerms.add(token);
        }

        // A new section supplies its own subject context instead of repeating a distant ancestor title.
        if (!isNavigation) for (const token of [...headings.values()].at(-1) ?? []) line.headingTerms.add(token);
      });
    }

    if ('children' in node) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push({ node: node.children[index], navigation: isNavigation, heading });
    }
  }

  associateDefinitionPairs(lines, physicalLines);

  return lines;
}

/** Standalone inline-code declarations can introduce prose definitions without Markdown headings. */
function associateDefinitionPairs(lines: ReadableLine[], physicalLines: readonly string[]): void {
  for (let index = 0; index < lines.length - 1; index += 1) {
    if (!lines[index].codeTerms.size || !standaloneCodeDeclaration(physicalLines[index])) continue;

    const next = index + (physicalLines[index + 1].trim() ? 1 : 2);

    if (!lines[next]?.bodyTerms.size || standaloneCodeDeclaration(physicalLines[next])) continue;

    for (const line of [lines[index], lines[next]]) {
      line.definitionTerms = new Set(lines[index].codeTerms);
      line.definitionStart = index;
      line.definitionEnd = next;
    }
  }
}

function standaloneCodeDeclaration(line: string): boolean {
  return /^(?:`[^`\n]+`)+(?:\s*\([^()\n]*\))?$/u.test(line.trim());
}

function startHeading(headings: Map<number, Set<string>>, depth: number): Set<string> {
  for (const previousDepth of headings.keys()) if (previousDepth >= depth) headings.delete(previousDepth);

  const terms = new Set<string>();

  headings.set(depth, terms);

  return terms;
}

function words(text: string): string[] {
  return [...segmenter.segment(text.normalize('NFC').toLowerCase())]
    .flatMap(item => item.isWordLike ? item.segment.match(/[\p{L}\p{N}_]+/gu) ?? [] : []);
}

function focusTerms(focus?: string): string[] {
  return [...new Set(words(Array.from(focus ?? '').slice(0, 400).join('')))].slice(0, 32);
}

function labelWords(text?: string): string[] {
  return words(Array.from(text ?? '').slice(0, 400).join(''));
}
