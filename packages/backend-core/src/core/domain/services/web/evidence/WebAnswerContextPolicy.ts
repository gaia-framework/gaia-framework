import type { ToolInvocation } from '../../../models/tools/ToolInvocation.js';
import { normalizePublicWebUrl } from '../retrieval/WebCapturePolicy.js';
import { extractReferencedWebUrls } from './WebCitationPolicy.js';

interface ResultTextBudget { characters: number; nodes: number; jsonCharacters: number }

function* resultStrings(value: unknown, budget: ResultTextBudget, depth = 0): Generator<string> {
  if (budget.nodes <= 0 || depth > 32) return;

  budget.nodes -= 1;

  if (typeof value === 'string') {
    yield* decodedResultStrings(value, budget, depth);
  } else if (value && typeof value === 'object') {
    for (const key in value) {
      if (budget.nodes <= 0) break;
      if (Object.hasOwn(value, key)) yield* resultStrings((value as Record<string, unknown>)[key], budget, depth + 1);
    }
  }
}

function* decodedResultStrings(value: string, budget: ResultTextBudget, depth: number): Generator<string> {
  // Some legacy tools serialize a Markdown body or document list as JSON.
  if (value.length <= 24000 && value.length <= budget.jsonCharacters && /^\s*[[{"]/u.test(value)) {
    budget.jsonCharacters -= value.length;

    try {
      const decoded: unknown = JSON.parse(value);

      yield* resultStrings(decoded, budget, depth + 1);

      return;
    } catch { /* Plain returned text remains evidence. */ }
  }

  yield value;
}

function addExactResultUrl(value: string, urls: Set<string>): boolean {
  if (value.length > 2048 || /\s/u.test(value)) return false;

  try {
    urls.add(normalizePublicWebUrl(value));

    return true;
  } catch { return false; }
}

function completeReferencePrefix(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // Markdown destinations can contain encoded spaces; only a complete physical
  // line is a safe conservative cutoff. Oversized final lines grant no authority.
  const end = Math.max(text.lastIndexOf('\n', limit - 1), text.lastIndexOf('\r', limit - 1));

  return end < 0 ? '' : text.slice(0, end + 1);
}

function collectResultText(value: string, urls: Set<string>, texts: string[], budget: ResultTextBudget): void {
  // Recognize cheap standalone URL fields even after the prose/excerpt budget is spent.
  if (addExactResultUrl(value, urls)) return;

  if (/^\s*[[{]/u.test(value)) {
    const jsonPrefix = value.slice(0, Math.min(262144, budget.jsonCharacters));

    budget.jsonCharacters -= jsonPrefix.length;

    for (const token of jsonPrefix.matchAll(/"https?:(?:[^"\\]|\\.){1,4096}"/gu)) {
      try { addExactResultUrl(JSON.parse(token[0]) as string, urls); } catch { /* Incomplete JSON tokens grant no URL authority. */ }
    }
  }

  const limit = Math.min(4000, budget.characters);
  const excerpt = Array.from(value.slice(0, limit * 2)).slice(0, limit).join('');

  budget.characters -= Array.from(excerpt).length;

  if (!excerpt.trim()) return;

  texts.push(excerpt);

  for (const url of extractReferencedWebUrls(completeReferencePrefix(value, excerpt.length))) urls.add(url);
}

function completedRetrievalTarget(invocation: ToolInvocation): string | undefined {
  const targetFunctions = new Map<string, readonly string[]>([
    ['firecrawl', ['scrape_url', 'crawl_url']],
    ['puppeteer', ['open_url', 'scrape_content', 'crawl_and_scrape_page']],
  ]);

  if (!targetFunctions.get(invocation.toolId)?.includes(invocation.functionName)) return undefined;

  const args = invocation.displayArguments?.value;

  if (!args || typeof args !== 'object' || !('url' in args) || typeof args.url !== 'string') return undefined;

  try { return normalizePublicWebUrl(args.url); } catch { return undefined; }
}

export interface WebAnswerToolContext {
  urls: Set<string>;
  toolTexts: string[];
  toolContexts: string[];
}

/** Current/trigger user text must come first. Bounds keep old large context from dominating work. */
export function collectUserReferenceUrls(texts: readonly string[]): Set<string> {
  const urls = new Set<string>();
  let remaining = 24000;

  for (const text of texts) {
    if (remaining <= 0) break;

    const prefix = completeReferencePrefix(text, remaining);

    remaining -= Math.min(text.length, remaining);

    for (const url of extractReferencedWebUrls(prefix)) urls.add(url);
  }

  return urls;
}

/** Call only with canonical invocation rows already authorized by the application service.
 * Work is bounded before Markdown parsing/serialization: 128 invocations, 2,000 JSON nodes, depth 32,
 * 24k prose codepoints, and 512k serialized JSON characters. URL fields do not consume
 * prose budget. Excerpts never establish managed capture/source-panel provenance.
 */
export function buildWebAnswerToolContext(invocations: readonly ToolInvocation[], citedUrls: ReadonlySet<string>): WebAnswerToolContext {
  const urls = new Set<string>();
  const toolTexts: string[] = [];
  const contexts: { text: string; priority: number }[] = [];
  const budget: ResultTextBudget = { characters: 24000, nodes: 2000, jsonCharacters: 524288 };

  for (const invocation of invocations.slice(0, 128)) {
    if (!isCompatibleCompletedResult(invocation)) continue;

    const item = invocationContext(invocation, budget, citedUrls);

    for (const url of item.urls) urls.add(url);

    toolTexts.push(...item.toolTexts);

    if (!item.toolContexts.length) continue;

    contexts.push({ text: item.toolContexts[0], priority: Number(Array.from(item.urls).some(url => citedUrls.has(url))) });
    contexts.sort((left, right) => right.priority - left.priority);

    if (contexts.length > 6) contexts.pop();
  }

  return { urls, toolTexts, toolContexts: contexts.map(context => context.text) };
}

function isCompatibleCompletedResult(invocation: ToolInvocation): boolean {
  return !!invocation && typeof invocation.id === 'string' && invocation.id.length > 0
    && typeof invocation.toolId === 'string' && invocation.toolId.length > 0
    && typeof invocation.functionName === 'string' && invocation.functionName.length > 0
    && invocation.status === 'completed' && invocation.displayResult?.value != null
    && invocation.toolId !== 'web' && !['web_search', 'web_open', 'web_find', 'web_follow_link'].includes(invocation.functionName);
}

function invocationContext(invocation: ToolInvocation, budget: ResultTextBudget, citedUrls: ReadonlySet<string>): WebAnswerToolContext {
  const urls = new Set<string>();
  const texts: string[] = [];
  let hasResultText = false;

  // A preceding large result cannot starve a later ordinary URL field/result list.
  collectShallowResultUrls(invocation.displayResult!.value, urls, { nodes: 128 });

  for (const value of resultStrings(invocation.displayResult!.value, budget)) {
    hasResultText ||= value.slice(0, 4000).trim().length > 0;
    collectResultText(value, urls, texts, budget);
  }

  const target = completedRetrievalTarget(invocation);

  if (target && (hasResultText || hasKnownRetrievalResult(invocation.displayResult!.value))) urls.add(target);

  if (!urls.size) return { urls, toolTexts: texts, toolContexts: [] };

  const context = JSON.stringify({ toolId: invocation.toolId, functionName: invocation.functionName,
    ...(target ? { targetUrl: target } : {}),
    urls: Array.from(urls).sort((left, right) => Number(citedUrls.has(right)) - Number(citedUrls.has(left))).slice(0, 20),
    resultExcerpts: texts });

  return { urls, toolTexts: texts, toolContexts: [Array.from(context.slice(0, 8000)).slice(0, 4000).join('')] };
}

function collectShallowResultUrls(value: unknown, urls: Set<string>, budget: { nodes: number }, depth = 0): void {
  if (budget.nodes-- <= 0 || depth > 4) return;

  if (typeof value === 'string') {
    addExactResultUrl(value, urls);

    return;
  }

  if (!value || typeof value !== 'object') return;

  for (const key in value) {
    if (budget.nodes <= 0) break;
    if (Object.hasOwn(value, key)) collectShallowResultUrls((value as Record<string, unknown>)[key], urls, budget, depth + 1);
  }
}

function hasKnownRetrievalResult(value: unknown): boolean {
  if (typeof value === 'string') return value.slice(0, 4000).trim().length > 0;

  if (Array.isArray(value)) return value.length > 0;

  if (value && typeof value === 'object') { for (const key in value) if (Object.hasOwn(value, key)) return true; }

  return false;
}
