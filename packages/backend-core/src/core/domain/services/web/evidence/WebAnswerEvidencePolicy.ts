import type { WebCapture } from '../../../models/web/WebCapture.js';
import type { WebEvidenceObservation } from '../../../ports/repositories/web/WebRetrievalRepository.js';
import type { WebCitationCorrection } from '../../../ports/services/WebRetrievalService.js';
import { captureWindow } from '../retrieval/WebCapturePolicy.js';
import { presentSearchDiscovery } from '../retrieval/WebSearchDiscovery.js';

type Evidence = WebCitationCorrection['evidence'][number];
interface FindMatch { line: number; text: string; followingContext?: unknown }

/** Captured bytes establish identity; only immutable tool observations establish what was shown. */
export function buildWebAnswerEvidence(captures: readonly WebCapture[], observations: readonly WebEvidenceObservation[], citedUrls: ReadonlySet<string>): Evidence[] {
  const authorized = new Map(captures.map(capture => [capture.id, capture]));
  const passages = observations.slice(-128).flatMap(observation => observationEvidence(authorized, observation));
  const openedUrls = new Set(passages.filter(passage => passage.observedKind === 'extracted_page').map(passage => passage.url));
  const candidates = passages.filter(passage => passage.observedKind === 'extracted_page' || !openedUrls.has(passage.url));
  const priority = (entry: Evidence) => Number(citedUrls.has(entry.url)) * 2 + Number(entry.observedKind === 'extracted_page');

  // Recent cached windows/finds remain distinct even when they share a page URL.
  candidates.reverse();

  candidates.sort((left, right) => priority(right) - priority(left));

  return selectWebAnswerEvidence(candidates, citedUrls);
}

/** Reserve source coverage and shown-window breadth before recent find fragments fill the bounded payload. */
export function selectWebAnswerEvidence(candidates: readonly Evidence[], citedUrls: ReadonlySet<string>): Evidence[] {
  const selected: Evidence[] = [];
  const included = new Set<Evidence>();
  let remaining = 24000;

  const include = (entry: Evidence, limit: number): number => {
    const characters = Array.from(entry.content).slice(0, Math.min(4000, limit, remaining));
    const content = characters.join('');

    // Compare only retained bytes: a longer observed window may be clipped before a later find.
    if (!content.trim() || selected.length >= 24 || selected.some(passage => containsShownFragment(passage, entry, content))) return 0;

    selected.push({ ...entry, content });
    included.add(entry);
    remaining -= characters.length;

    return characters.length;
  };

  const groups = sourceReservations(candidates, citedUrls);
  const reserved = Math.floor(24000 / Math.max(1, groups.length));
  const reservations = groups.map(group => ({ ...group,
    used: include(group.recent, Math.floor(reserved / (group.broad === group.recent ? 1 : 2))) }));

  for (const group of reservations) {
    if (group.broad !== group.recent) include(group.broad, reserved - group.used);
  }

  for (const entry of candidates) {
    if (!remaining || selected.length >= 24) break;
    if (!included.has(entry)) include(entry, 4000);
  }

  return selected;
}

function sourceReservations(candidates: readonly Evidence[], citedUrls: ReadonlySet<string>) {
  const urls = [...new Set([...citedUrls, ...candidates.map(entry => entry.url)])]
    .filter(url => candidates.some(entry => entry.url === url && entry.content.trim())).slice(0, 12);

  return urls.map(url => {
    const recent = candidates.find(entry => entry.url === url && entry.content.trim())!;
    // Text length also retains a long single-line read over a short multi-line find context.
    const broad = candidates.filter(entry => sameSource(entry, recent) && entry.content.trim()).reduce((largest, entry) =>
      Array.from(entry.content).length > Array.from(largest.content).length ? entry : largest, recent);

    return { recent, broad };
  });
}

function sameSource(left: Evidence, right: Evidence): boolean {
  return left.sourceRef === right.sourceRef && left.url === right.url && left.observedKind === right.observedKind;
}

function containsShownFragment(parent: Evidence, child: Evidence, content: string): boolean {
  if (!sameSource(parent, child) || !parent.content.includes(content.trim())) return false;

  const outer = retainedLines(parent, parent.content);
  const inner = retainedLines(child, content);

  return !outer || !inner || (outer.start <= inner.start && outer.end >= inner.end);
}

function retainedLines(passage: Evidence, content: string): { start: number; end: number } | undefined {
  if (passage.startLine === undefined || passage.endLine === undefined) return undefined;

  const leading = content.slice(0, content.length - content.trimStart().length).split('\n').length - 1;
  const start = passage.startLine + leading;

  return { start, end: Math.min(passage.endLine, start + content.trim().split('\n').length - 1) };
}

function observationEvidence(captures: ReadonlyMap<string, WebCapture>, observation: WebEvidenceObservation): Evidence[] {
  const result = record(observation.result);

  if (!result) return [];

  if (Array.isArray(result.results)) {
    return presentSearchDiscovery(result).results.flatMap(entry => {
      const capture = captures.get(entry.sourceRef);

      if (capture?.toolInvocationId !== observation.toolInvocationId || capture.kind !== 'search_result'
        || capture.url !== entry.url || capture.observedAt !== entry.observedAt || !capture.content.startsWith(entry.snippet)) return [];

      return entry.snippet ? [evidence(capture, observation.toolInvocationId, entry.snippet)] : [];
    });
  }

  const capture = typeof result.sourceRef === 'string' ? captures.get(result.sourceRef) : undefined;

  if (!capture || result.url !== capture.url || result.observedKind !== capture.kind) return [];

  if (Array.isArray(result.matches)) return findEvidence(capture, observation.toolInvocationId, result.matches);

  if (capture.kind !== 'extracted_page' || result.observedAt !== capture.observedAt || !Number.isInteger(result.startLine) || !Number.isInteger(result.endLine)
    || Number(result.startLine) < 1 || Number(result.endLine) < Number(result.startLine) || typeof result.content !== 'string') return [];

  const expected = captureWindow(capture, Number(result.startLine), Number(result.endLine) - Number(result.startLine) + 1);

  if (expected.endLine !== result.endLine || expected.content !== result.content || !result.content) return [];

  return [{ ...evidence(capture, observation.toolInvocationId, result.content), startLine: expected.startLine, endLine: expected.endLine }];
}

function findEvidence(capture: WebCapture, invocationId: string, matches: readonly unknown[]): Evidence[] {
  const lines = capture.content.split('\n');
  const valid = matches.slice(0, 20).flatMap(value => {
    const match = record(value);

    if (!match || !Number.isInteger(match.line) || Number(match.line) < 1 || typeof match.text !== 'string'
      || !match.text || Array.from(match.text).length > 500 || !lines[Number(match.line) - 1]?.includes(match.text)) return [];

    return [{ line: Number(match.line), text: match.text, followingContext: match.followingContext }];
  });
  let remaining = 12000 - valid.reduce((sum, match) => sum + Array.from(match.text).length, 0);

  return valid.flatMap(match => {
    const excerpt = { ...evidence(capture, invocationId, match.text), startLine: match.line, endLine: match.line };
    const context = followingEvidence(capture, invocationId, match, lines, remaining);

    if (!context) return [excerpt];

    remaining -= Array.from(context.content).length;

    return [excerpt, context];
  });
}

function followingEvidence(capture: WebCapture, invocationId: string, match: FindMatch, lines: readonly string[], remaining: number): Evidence | undefined {
  const context = record(match.followingContext);

  if (!context || !Number.isInteger(context.startLine) || !Number.isInteger(context.endLine) || typeof context.content !== 'string' || !context.content) return undefined;

  const start = Number(context.startLine);
  const end = Number(context.endLine);
  const characters = Array.from(context.content).length;

  if (start !== match.line + 1 || end < start || end > match.line + 2 || end > lines.length) return undefined;

  if (characters > Math.min(1000, remaining) || context.content.split('\n').length !== end - start + 1) return undefined;

  if (!lines.slice(start - 1, end).join('\n').startsWith(context.content)) return undefined;

  return { ...evidence(capture, invocationId, context.content), startLine: start, endLine: end };
}

function evidence(capture: WebCapture, toolInvocationId: string, content: string): Evidence {
  return { sourceRef: capture.id, toolInvocationId, url: capture.url, title: capture.title, observedKind: capture.kind, content };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
