import assert from 'node:assert/strict';
import type { WebCapture } from '../../../../models/web/WebCapture.js';
import type { ToolInvocation } from '../../../../models/tools/ToolInvocation.js';
import { buildWebFinalCandidateContext } from './WebFinalCandidateContextPolicy.js';
import { captureWindow } from '../../retrieval/WebCapturePolicy.js';
import { createSearchDiscovery } from '../../retrieval/WebSearchDiscovery.js';

const capture: WebCapture = { id: 'page', scope: { userId: 'u', conversationId: 'c', runId: 'r' }, toolInvocationId: 'open',
  provider: 'tavily', kind: 'extracted_page', url: 'https://example.org/page', observedAt: '2026-10-21T00:00:00Z', content: 'Shown content',
  links: [{ id: 'link-1', url: 'https://example.org/next', text: 'Next' }] };
const invocation = (id: string, functionName: string): ToolInvocation => ({ id, functionName, runId: 'r', conversationId: 'c', toolId: 'web',
  status: 'completed', createdAt: new Date(), updatedAt: new Date() });
const search: ToolInvocation = { ...invocation('search', 'web_search'), displayArguments: { value: { query: 'Original query', includeDomains: ['example.org'], language: 'de' } } };

describe('Authorized web terminal planning context', () => {
  it('keeps accepted empty searches as canonical request context without turning them into source evidence', () => {
    const result = buildWebFinalCandidateContext('r', [], [search], [{ toolInvocationId: 'search', result: { results: [] } }]);

    assert.deepEqual(result.searches, [{ invocationId: 'search', arguments: search.displayArguments!.value, resultCount: 0 }]);
    assert.deepEqual(result.sources, []);
  });

  it('requires current completed searches and actual immutable observations', () => {
    for (const item of [{ ...search, status: 'failed' as const }, { ...search, runId: 'other' }, { ...search, functionName: 'other' },
    { ...search, displayArguments: { value: { query: 'query', unexpected: true } } }]) {
      assert.deepEqual(buildWebFinalCandidateContext('r', [], [item], [{ toolInvocationId: 'search', result: { results: [] } }]).searches, []);
    }

    assert.deepEqual(buildWebFinalCandidateContext('r', [], [search], []).searches, []);
  });

  it('exposes only actually returned handles and exact returned recorded links', () => {
    const result = { ...captureWindow(capture), links: [...capture.links, { id: 'invented', url: 'https://invented.org/' }] };
    const context = buildWebFinalCandidateContext('r', [capture], [invocation('open', 'web_open')], [{ toolInvocationId: 'open', result }]);

    assert.deepEqual(context.sources, [{ sourceRef: 'page', observedKind: 'extracted_page', links: capture.links }]);

    const hiddenLinks = buildWebFinalCandidateContext('r', [capture], [invocation('open', 'web_open')], [{ toolInvocationId: 'open', result: { ...result, links: [] } }]);

    assert.deepEqual(hiddenLinks.sources[0].links, []);

    for (const patch of [{ sourceRef: 'unknown' }, { url: 'https://other.org/' }, { observedAt: 'old' }, { content: 'Forged bytes' }]) {
      assert.deepEqual(buildWebFinalCandidateContext('r', [capture], [invocation('open', 'web_open')], [{ toolInvocationId: 'open', result: { ...result, ...patch } }]).sources, []);
    }
  });

  it('does not substitute a same-URL capture or unrelated search invocation', () => {
    const snippet = { ...capture, id: 'snippet', kind: 'search_result' as const, toolInvocationId: 'search' };
    const result = createSearchDiscovery([snippet]);

    assert.equal(buildWebFinalCandidateContext('r', [snippet], [search], [{ toolInvocationId: 'search', result }]).sources[0].sourceRef, 'snippet');
    assert.deepEqual(buildWebFinalCandidateContext('r', [{ ...snippet, id: 'other' }], [search], [{ toolInvocationId: 'search', result }]).sources, []);
    assert.deepEqual(buildWebFinalCandidateContext('r', [snippet], [invocation('other', 'web_search')], [{ toolInvocationId: 'other', result }]).sources, []);
  });

  it('bounds recent search/source planning context', () => {
    const invocations = Array.from({ length: 30 }, (_, index) => ({ ...search, id: `search-${index}` }));
    const observations = invocations.map(item => ({ toolInvocationId: item.id, result: { results: [] } }));
    const context = buildWebFinalCandidateContext('r', [], invocations, observations);

    assert.equal(context.searches.length, 12);
    assert.equal(context.searches[0].invocationId, 'search-18');
  });

  it('projects the persisted effective search request for parent refinements, never mutable display or result filters', () => {
    const request = { query: 'Kürzere Begriffe', topic: 'news' as const, searchDepth: 'advanced' as const, maxResults: 3,
      language: 'de', filterByLanguage: true, includeDomains: ['developer.mozilla.org'], excludeDomains: [], filterByPublishedDate: false };
    const refined = { ...search, displayArguments: { value: { query: 'Kürzere Begriffe', basedOnInvocationId: 'parent' } } };
    const result = { results: [], searchConstraints: { language: 'en', filterByLanguage: false } };
    const projected = buildWebFinalCandidateContext('r', [], [refined], [{ toolInvocationId: 'search', result, canonicalSearchRequest: request }]);

    assert.deepEqual(projected.searches, [{ invocationId: 'search', arguments: request, resultCount: 0 }]);
    request.includeDomains.push('changed.example');

    assert.deepEqual(projected.searches[0].arguments.includeDomains, ['developer.mozilla.org']);
    assert.deepEqual(buildWebFinalCandidateContext('r', [], [refined], [{ toolInvocationId: 'search', result }]).searches, []);
  });

  it('retains later recorded links behind breadcrumb prefixes and prioritizes the most recently shown source', () => {
    const links = Array.from({ length: 30 }, (_, index) => ({ id: `link-${index}`, url: `https://example.org/${index}`, text: `Recorded target ${index}` }));
    const page = { ...capture, links };
    const old = { ...page, id: 'old' };
    const context = buildWebFinalCandidateContext('r', [page, old], [invocation('old', 'web_open'), invocation('open', 'web_open'), invocation('read', 'web_open')], [
      { toolInvocationId: 'old', result: captureWindow(page) }, { toolInvocationId: 'open', result: captureWindow(old) },
      { toolInvocationId: 'read', result: captureWindow(page) },
    ]);

    assert.equal(context.sources[0].sourceRef, 'page');
    assert(context.sources[0].links.some(link => link.id === 'link-17'));
  });
});

describe('Completed web read execution planning context', () => {
  const parent = { ...capture, id: 'parent', toolInvocationId: 'initial', url: 'https://example.org/start' };
  const target = { ...capture, id: 'target', toolInvocationId: 'follow', url: 'https://example.org/next' };
  const initial = { ...invocation('initial', 'web_open'), displayArguments: { value: { url: parent.url } } };
  const follow = { ...invocation('follow', 'web_follow_link'), displayArguments: { value: { sourceRef: parent.id, linkId: 'link-1' } } };
  const observations = [{ toolInvocationId: initial.id, result: captureWindow(parent) },
    { toolInvocationId: follow.id, result: captureWindow(target) }];

  it('records the original open and a previously returned parent link leading to the actual target', () => {
    const result = buildWebFinalCandidateContext('r', [parent, target], [initial, follow], observations);

    assert.deepEqual(result.readHistory, { omittedCount: 0, reads: [
        { invocationId: 'initial', tool: 'web_open', sourceRef: 'parent', url: parent.url, startLine: 1, endLine: 1, totalLines: 1,
          origin: { kind: 'url', url: parent.url } },
        { invocationId: 'follow', tool: 'web_follow_link', sourceRef: 'target', url: target.url, startLine: 1, endLine: 1, totalLines: 1,
          origin: { kind: 'link', sourceRef: 'parent', linkId: 'link-1' } },
      ] });
  });

  it('omits origins for missing, future, unreturned or inconsistent parent links without losing actual target reads', () => {
    const withoutParent = buildWebFinalCandidateContext('r', [parent, target], [initial, follow], observations.slice(1));

    assert.equal(withoutParent.readHistory?.reads[0].origin, undefined);

    const future = buildWebFinalCandidateContext('r', [parent, target], [initial, follow], [...observations].reverse());

    assert.equal(future.readHistory?.reads[0].origin, undefined);

    const hidden = [{ ...observations[0], result: { ...captureWindow(parent), links: [] } }, observations[1]];

    assert.equal(buildWebFinalCandidateContext('r', [parent, target], [initial, follow], hidden).readHistory?.reads[1].origin, undefined);

    for (const value of [{ sourceRef: 'unknown', linkId: 'link-1' }, { sourceRef: 'parent', linkId: 'invented' },
    { sourceRef: 'parent', linkId: ['link-1'] }]) {
      const changed = { ...follow, displayArguments: { value } };

      assert.equal(buildWebFinalCandidateContext('r', [parent, target], [initial, changed], observations).readHistory?.reads[1].origin, undefined);
    }

    const wrongParent = { ...parent, links: [{ ...parent.links[0], url: 'https://example.org/other' }] };

    assert.equal(buildWebFinalCandidateContext('r', [wrongParent, target], [initial, follow], observations).readHistory?.reads[1].origin, undefined);
  });

  it('does not use missing, failed, foreign-Run or forged window observations as current execution history', () => {
    for (const item of [{ ...initial, runId: 'other' }, { ...initial, status: 'failed' as const }, { ...initial, functionName: 'other' }]) {
      assert.deepEqual(buildWebFinalCandidateContext('r', [parent], [item], observations.slice(0, 1)).readHistory, { reads: [], omittedCount: 0 });
    }

    assert.deepEqual(buildWebFinalCandidateContext('r', [parent], [initial], []).readHistory?.reads, []);

    for (const patch of [{ sourceRef: 'unknown' }, { url: target.url }, { content: 'Forged body' }, { observedAt: 'old' }]) {
      const changed = [{ toolInvocationId: 'initial', result: { ...captureWindow(parent), ...patch } }];

      assert.deepEqual(buildWebFinalCandidateContext('r', [parent], [initial], changed).readHistory?.reads, []);
    }
  });

  it('records cached reads and finds without expanding their passage authority', () => {
    const cached = { ...invocation('cached', 'web_open'), displayArguments: { value: { sourceRef: target.id, startLine: 1 } } };
    const find = { ...invocation('find', 'web_find'), displayArguments: { value: { sourceRef: target.id, text: 'absent' } } };
    const result = buildWebFinalCandidateContext('r', [target], [cached, find], [
      { toolInvocationId: 'cached', result: captureWindow(target) },
      { toolInvocationId: 'find', result: { sourceRef: target.id, url: target.url, observedKind: target.kind, matches: [] } },
    ]);

    assert.deepEqual(result.readHistory?.reads, [
      { invocationId: 'cached', tool: 'web_open', sourceRef: 'target', url: target.url, startLine: 1, endLine: 1, totalLines: 1,
        origin: { kind: 'source', sourceRef: 'target' } },
      { invocationId: 'find', tool: 'web_find', sourceRef: 'target', url: target.url, matchCount: 0,
        origin: { kind: 'source', sourceRef: 'target' } },
    ]);
    assert(result.readHistory?.reads.every(read => !('content' in read)));
  });

  it('preserves CE remaining cached lines from the capture instead of trusting observation planning fields', () => {
    const page = { ...parent, content: Array.from({ length: 100 }, (_, index) => `Line ${index + 1}: retained text`).join('\n') };
    const shown = captureWindow(page, 1, 76);
    const result = buildWebFinalCandidateContext('r', [page], [initial], [{ toolInvocationId: initial.id,
      result: { ...shown, totalLines: 999999, moreLinesAvailable: false,
        cachedWindows: { next: { startLine: 999999, endLine: 999999, lineCount: 1 } } } }]);
    const read = result.readHistory!.reads[0];

    assert.equal(read.totalLines, 100);
    assert.deepEqual(read.cachedWindows, { next: { startLine: 77, endLine: 100, lineCount: 24 } });
    assert.equal(read.endLine, 76);
    assert(!JSON.stringify(result).includes('Line 77: retained text'));
    assert(!JSON.stringify(result).includes('content'));
  });

  it('offers bounded previous and next cached ranges only within the immutable capture', () => {
    const page = { ...parent, content: Array.from({ length: 200 }, (_, index) => `Line ${index + 1}`).join('\n') };

    for (const [startLine, lineCount, expected] of [
      [1, 80, { next: { startLine: 81, endLine: 160, lineCount: 80 } }],
      [90, 11, { previous: { startLine: 10, endLine: 89, lineCount: 80 }, next: { startLine: 101, endLine: 180, lineCount: 80 } }],
      [190, 11, { previous: { startLine: 110, endLine: 189, lineCount: 80 } }],
    ] as const) {
      const result = buildWebFinalCandidateContext('r', [page], [initial], [{ toolInvocationId: initial.id,
        result: captureWindow(page, startLine, lineCount) }]);
      const read = result.readHistory!.reads[0];

      assert.equal(read.totalLines, 200);
      assert.deepEqual(read.cachedWindows, expected);

      for (const range of Object.values(read.cachedWindows!)) {
        const actual = captureWindow(page, range.startLine, range.lineCount);

        assert.equal(actual.endLine, range.endLine);
        assert(range.startLine >= 1 && range.endLine <= read.totalLines! && range.lineCount <= 80);
      }
    }
  });

  it('computes adjacent cached ranges through actual character-bounded capture windows', () => {
    const page = { ...parent, content: ['a'.repeat(12001), 'second', 'third', 'fourth'].join('\n') };
    const result = buildWebFinalCandidateContext('r', [page], [initial], [{ toolInvocationId: initial.id,
      result: captureWindow(page, 4, 1) }]);

    assert.deepEqual(result.readHistory!.reads[0].cachedWindows,
      { previous: { startLine: 1, endLine: 1, lineCount: 1 } });

    const first = buildWebFinalCandidateContext('r', [page], [initial], [{ toolInvocationId: initial.id,
      result: captureWindow(page) }]);

    assert.equal(first.readHistory!.reads[0].endLine, 1);
    assert.deepEqual(first.readHistory!.reads[0].cachedWindows,
      { next: { startLine: 2, endLine: 4, lineCount: 3 } });
  });

  it('never adds cached-window authority to invalid shown windows or find-only observations', () => {
    const page = { ...parent, content: 'Shown\nUnshown' };
    const shown = captureWindow(page, 1, 1);

    for (const patch of [{ content: 'Forged text' }, { endLine: 2 }, { observedAt: 'old' }]) {
      const result = buildWebFinalCandidateContext('r', [page], [initial], [{ toolInvocationId: initial.id,
        result: { ...shown, ...patch, totalLines: 100 } }]);

      assert.deepEqual(result.readHistory?.reads, []);
    }

    const find = invocation('find', 'web_find');
    const result = buildWebFinalCandidateContext('r', [page], [find], [{ toolInvocationId: find.id,
      result: { sourceRef: page.id, url: page.url, observedKind: page.kind, matches: [], totalLines: 100,
        startLine: 1, endLine: 1, content: 'Forged text' } }]);

    assert.equal(result.readHistory!.reads[0].totalLines, undefined);
    assert.equal(result.readHistory!.reads[0].cachedWindows, undefined);
  });

  it('keeps the existing open start-line bound without capping valid window end lines', () => {
    const page = { ...parent, content: '\n'.repeat(100099) };
    const read = (startLine: number, lineCount: number) => buildWebFinalCandidateContext('r', [page], [initial], [
      { toolInvocationId: initial.id, result: captureWindow(page, startLine, lineCount) },
    ]).readHistory!.reads[0];

    assert.deepEqual(read(99920, 80).cachedWindows?.next, { startLine: 100000, endLine: 100079, lineCount: 80 });
    assert.deepEqual(read(100000, 80).cachedWindows, { previous: { startLine: 99920, endLine: 99999, lineCount: 80 } });
    assert.equal(read(100081, 20).cachedWindows, undefined);
  });

  it('does not treat an array-shaped search observation under a read tool as a validated window', () => {
    const snippet = { ...parent, kind: 'search_result' as const };

    for (const functionName of ['web_open', 'web_follow_link']) {
      const item = { ...initial, functionName };
      const result = buildWebFinalCandidateContext('r', [snippet], [item], [
        { toolInvocationId: item.id, result: createSearchDiscovery([snippet]) },
      ]);

      assert.deepEqual(result.readHistory?.reads, []);
    }
  });

  it('omits missing, sanitized or mismatched open input origins while preserving validated returned windows', () => {
    for (const value of [undefined, { url: '[redacted]' }, { url: target.url }, { sourceRef: target.id }]) {
      const changed = { ...initial, displayArguments: value ? { value } : undefined };
      const result = buildWebFinalCandidateContext('r', [parent, target], [changed], observations.slice(0, 1));

      assert.equal(result.readHistory?.reads.length, 1);
      assert.equal(result.readHistory?.reads[0].origin, undefined);
    }
  });

  it('bounds read history, preserves the first read and newest reads, and counts omissions', () => {
    const invocations = Array.from({ length: 35 }, (_, index) => ({ ...initial, id: `read-${index}` }));
    const observations = invocations.map(item => ({ toolInvocationId: item.id, result: captureWindow(parent) }));
    const history = buildWebFinalCandidateContext('r', [parent], invocations, observations).readHistory!;

    assert.equal(history.reads.length, 24);
    assert.equal(history.omittedCount, 11);
    assert.equal(history.reads[0].invocationId, 'read-0');
    assert.equal(history.reads[1].invocationId, 'read-12');
    assert.equal(history.reads.at(-1)?.invocationId, 'read-34');

    const long = { ...parent, url: `https://example.org/${'x'.repeat(1900)}` };
    const longInvocations = invocations.map(item => ({ ...item, displayArguments: { value: { url: long.url } } }));
    const longObservations = longInvocations.map(item => ({ toolInvocationId: item.id, result: captureWindow(long) }));
    const bounded = buildWebFinalCandidateContext('r', [long], longInvocations, longObservations).readHistory!;

    assert(new TextEncoder().encode(JSON.stringify(bounded.reads)).byteLength <= 12_000);
    assert.equal(bounded.omittedCount, 35 - bounded.reads.length);
    assert.equal(bounded.reads[0].invocationId, 'read-0');

    const oversized = { ...parent, url: `https://example.org/${'x'.repeat(2100)}` };
    const omitted = buildWebFinalCandidateContext('r', [oversized], [initial], [
      { toolInvocationId: initial.id, result: captureWindow(oversized) },
    ]).readHistory;

    assert.deepEqual(omitted, { reads: [], omittedCount: 1 });
  });
});
