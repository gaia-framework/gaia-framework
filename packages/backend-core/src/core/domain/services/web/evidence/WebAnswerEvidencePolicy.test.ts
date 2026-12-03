import assert from 'node:assert/strict';
import type { WebCapture } from '../../../models/web/WebCapture.js';
import { buildWebAnswerEvidence } from './WebAnswerEvidencePolicy.js';
import { captureFindResult, captureWindow } from '../retrieval/WebCapturePolicy.js';
import { createSearchDiscovery } from '../retrieval/WebSearchDiscovery.js';
import { findUnobservedWebQuotes } from './WebCitationPolicy.js';

describe('Shown web answer evidence', () => {
  const page: WebCapture = { id: 'page', scope: { userId: 'u', conversationId: 'c', runId: 'r' }, toolInvocationId: 'opened',
    provider: 'tavily', kind: 'extracted_page', url: 'https://example.com/', observedAt: '2026-10-21T00:00:00Z', links: [],
    content: [...Array.from({ length: 370 }, (_, index) => `Navigation ${index + 1}`), 'Map collections retain insertion order.'].join('\n') };
  const observation = (result: unknown, toolInvocationId = 'opened') => ({ toolInvocationId, result });

  it('retains an actually shown study window alongside a recent multi-match year find and removes repeated fragments', () => {
    const body = 'In vitro, removing nicotinic acid sensitized the tested cancer cells to FK866.';
    const capture = { ...page, content: [body, '', ...Array.from({ length: 19 }, (_, index) => `Metadata ${index}: 2026`),
        'Published: 22 October 2026', 'Version of record: 22 October 2026', '', 'UNREAD PRIVATE CAPTURE TAIL'].join('\n') };
    const shown = [observation(captureWindow(capture, 1, 2)),
    observation({ sourceRef: capture.id, url: capture.url, observedKind: capture.kind, ...captureFindResult(capture, '2026') }, 'year-find')];
    const result = buildWebAnswerEvidence([capture], [...shown,
    observation({ ...captureWindow(capture, 1, 2), content: capture.content }, 'forged-window'),
    observation({ sourceRef: capture.id, url: capture.url, observedKind: capture.kind,
      matches: [{ line: 1, text: 'UNREAD PRIVATE CAPTURE TAIL' }] }, 'forged-find')], new Set([capture.url]));

    assert(result.some(entry => entry.content.includes(body)));
    assert(result.some(entry => entry.content.includes('Published: 22 October 2026')));
    assert(!result.some(entry => entry.content.includes('UNREAD PRIVATE CAPTURE TAIL')));
    assert.equal(new Set(result.map(entry => entry.content.trim())).size, result.length);
    assert(result.length <= 24);
  });

  it('does not discard a later find because its containing observed window is clipped before that text', () => {
    const capture = { ...page, content: ['🌍'.repeat(5000), 'Later exact finding.'].join('\n') };
    const result = buildWebAnswerEvidence([capture], [observation(captureWindow(capture, 1, 2)),
    observation({ sourceRef: capture.id, url: capture.url, observedKind: capture.kind,
      matches: [{ line: 2, text: 'Later exact finding.' }] }, 'later-find')], new Set([capture.url]));

    assert(result.some(entry => entry.content === 'Later exact finding.'));
    assert(result.some(entry => entry.content.startsWith('🌍')));
    assert(result.every(entry => Array.from(entry.content).length <= 4000 && !/[\uD800-\uDBFF]$/u.test(entry.content)));
  });

  it('reserves a one-line long body and recent short contexts for each cited page within the same fair shares', () => {
    const pages = Array.from({ length: 12 }, (_, index) => ({ ...page, id: `body-${index}`, url: `https://example.com/${index}`,
      content: [`Body ${index}: ${'🌍'.repeat(5000)}`, `Metadata ${index}: 2026`, `Later ${index}: 2026`].join('\n') }));
    const observations = pages.flatMap(capture => [observation(captureWindow(capture, 1, 1), `open-${capture.id}`),
    observation({ sourceRef: capture.id, url: capture.url, observedKind: capture.kind, ...captureFindResult(capture, '2026') }, `find-${capture.id}`)]);
    const result = buildWebAnswerEvidence(pages, observations, new Set(pages.map(capture => capture.url)));

    for (const capture of pages) {
      const selected = result.filter(entry => entry.sourceRef === capture.id);

      assert(selected.some(entry => entry.content.startsWith('Body ')), capture.id);
      assert(selected.some(entry => entry.content.includes('2026')), capture.id);
      assert(selected.reduce((total, entry) => total + Array.from(entry.content).length, 0) <= 2000);
    }

    assert(result.length <= 24);
    assert(result.reduce((total, entry) => total + Array.from(entry.content).length, 0) <= 24000);
  });

  it('does not deduplicate or borrow fragments across refreshed captures with the same URL', () => {
    const old = { ...page, id: 'old', content: 'Shared actual text.\nOLD CAPTURE ONLY' };
    const fresh = { ...page, id: 'fresh', content: 'Shared actual text.\nFRESH CAPTURE ONLY', observedAt: '2026-10-22T00:00:00Z' };
    const result = buildWebAnswerEvidence([old, fresh], [observation(captureWindow(old, 1, 1)),
    observation(captureWindow(fresh, 1, 1), 'fresh-open')], new Set([page.url]));

    assert.equal(result.length, 2);
    assert.deepEqual(result.map(entry => entry.sourceRef), ['fresh', 'old']);
    assert(result.every(entry => entry.content === 'Shared actual text.'));
  });

  it('retains identical text shown at distinct physical locations with different surrounding roles', () => {
    const capture = { ...page, content: 'Publication header\n22 October 2026\nEvent header\n22 October 2026' };
    const result = buildWebAnswerEvidence([capture], [observation({ sourceRef: capture.id, url: capture.url,
      observedKind: capture.kind, ...captureFindResult(capture, '22 October 2026') }, 'dates')], new Set([capture.url]));

    assert(result.some(entry => entry.startLine === 2 && entry.content === '22 October 2026'));
    assert(result.some(entry => entry.startLine === 4 && entry.content === '22 October 2026'));
  });

  it('reserves the newest capture body before an older larger capture at the same URL', () => {
    const old = { ...page, id: 'old', content: 'OLD BODY '.repeat(1000) };
    const fresh = { ...page, id: 'fresh', content: ['NEW BODY '.repeat(300), 'A later exact finding.'].join('\n'), observedAt: '2026-10-22T00:00:00Z' };
    const result = buildWebAnswerEvidence([old, fresh], [observation(captureWindow(old)),
    observation(captureWindow(fresh, 1, 1), 'fresh-open'), observation({ sourceRef: fresh.id, url: fresh.url,
      observedKind: fresh.kind, matches: [{ line: 2, text: 'A later exact finding.' }] }, 'fresh-find')], new Set([page.url]));

    assert.equal(result[0].sourceRef, fresh.id);
    assert.equal(result[1].sourceRef, fresh.id);
    assert(result[1].content.startsWith('NEW BODY '));
    assert(result.filter(entry => entry.sourceRef === fresh.id).every(entry => !entry.content.includes('OLD BODY')));
  });

  it('prefers actually opened passages over a same-URL search snippet and includes later local reads without URL deduplication', () => {
    const search: WebCapture = { ...page, id: 'search', toolInvocationId: 'searched', kind: 'search_result', content: 'Map collections retain insertion order.' };
    const observations = [observation(createSearchDiscovery([search]), 'searched'), observation(captureWindow(page))];
    const first = buildWebAnswerEvidence([search, page], observations, new Set([page.url]));

    assert.equal(first.length, 1);
    assert.equal(first[0].observedKind, 'extracted_page');
    assert(!first[0].content.includes('insertion order'));

    const read = observation(captureWindow(page, 366, 16), 'local');
    const later = buildWebAnswerEvidence([search, page], [...observations, read], new Set([page.url]));

    assert.equal(later.length, 2);
    assert.equal(later[0].startLine, 366);
    assert(later[0].content.includes('insertion order'));
    assert.equal(buildWebAnswerEvidence([search], [observations[0]], new Set())[0].observedKind, 'search_result');
  });

  it('uses exact find excerpts and rejects forged handles, windows, URL associations and same-URL capture substitutions', () => {
    const find = { sourceRef: page.id, url: page.url, observedKind: page.kind, matches: [{ line: 371, text: 'Map collections retain insertion order.' }] };

    assert.deepEqual(buildWebAnswerEvidence([page], [observation(find, 'find')], new Set())[0], {
      sourceRef: page.id, toolInvocationId: 'find', url: page.url, title: undefined, observedKind: page.kind,
      content: find.matches[0].text, startLine: 371, endLine: 371,
    });

    for (const result of [{ ...find, sourceRef: 'missing' }, { ...find, url: 'https://other.example.org/' },
    { ...find, matches: [{ line: 1, text: find.matches[0].text }] }, { ...captureWindow(page), content: page.content },
    { ...captureWindow(page), observedAt: 'old' }]) {
      assert.deepEqual(buildWebAnswerEvidence([page], [observation(result)], new Set()), []);
    }

    const refreshed = { ...page, id: 'refresh', content: 'Different immutable body' };

    assert.deepEqual(buildWebAnswerEvidence([refreshed], [observation(captureWindow(page))], new Set()), []);
  });

  it('preserves actually shown find excerpts on search captures without treating them as opened pages', () => {
    const search: WebCapture = { ...page, kind: 'search_result' };
    const result = { sourceRef: search.id, url: search.url, observedKind: search.kind,
      matches: [{ line: 371, text: 'Map collections retain insertion order.' }] };
    const evidence = buildWebAnswerEvidence([search], [observation(result, 'find')], new Set([search.url]));

    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].observedKind, 'search_result');
    assert.equal(evidence[0].toolInvocationId, 'find');
    assert.equal(evidence[0].startLine, 371);
    assert.equal(evidence[0].content, result.matches[0].text);
    assert.deepEqual(buildWebAnswerEvidence([search], [observation(captureWindow(search))], new Set([search.url])), []);
  });

  it('uses bounded following context actually returned by find without exposing unseen neighboring lines', () => {
    const capture = { ...page, content: 'Navigation\nCollection.method()\nReturns the original collection.\nAdditional shown detail.\nHidden detail.' };
    const find = { sourceRef: capture.id, url: capture.url, observedKind: capture.kind,
      matches: [{ line: 2, text: 'Collection.method()', followingContext: { startLine: 3, endLine: 4,
          content: 'Returns the original collection.\nAdditional shown detail.' } }] };
    const shown = buildWebAnswerEvidence([capture], [observation(find, 'find')], new Set([capture.url]));

    assert.equal(shown.length, 2);
    assert(shown.some(entry => entry.startLine === 3 && entry.endLine === 4 && entry.content === find.matches[0].followingContext.content));
    assert(!shown.some(entry => entry.content.includes('Hidden detail')));

    const legacy = { ...find, matches: [{ line: 2, text: 'Collection.method()' }] };

    assert.deepEqual(buildWebAnswerEvidence([capture], [observation(legacy, 'find')], new Set()).map(entry => entry.content), ['Collection.method()']);
  });

  it('accepts an exact truncated prefix of returned following lines and rejects forged or unbounded context', () => {
    const capture = { ...page, content: 'Label\nDefinition of the method.\nSecond line.\nHidden line.' };
    const followingContext = { startLine: 2, endLine: 3, content: 'Definition of the method.\nSecond' };
    const read = (context: unknown) => buildWebAnswerEvidence([capture], [observation({ sourceRef: capture.id, url: capture.url,
      observedKind: capture.kind, matches: [{ line: 1, text: 'Label', followingContext: context }] }, 'find')], new Set());

    assert(read(followingContext).some(entry => entry.content === followingContext.content));

    for (const change of [{ startLine: 1 }, { startLine: 3 }, { endLine: 4 }, { endLine: 2 }, { startLine: 2.5 },
    { content: 'Different source text.' }, { content: 'Definition of the method.\nHidden line.' }, { content: 'x'.repeat(1001) }, { content: '' }]) {
      assert.deepEqual(read({ ...followingContext, ...change }).map(entry => entry.content), ['Label'], JSON.stringify(change));
    }
  });

  it('keeps total find excerpt and following-context evidence within the actual 12000 character return budget', () => {
    const capture = { ...page, content: Array.from({ length: 40 }, (_, index) => `${index} ${'x'.repeat(995)}`).join('\n') };
    const matches = Array.from({ length: 20 }, (_, index) => ({ line: index * 2 + 1,
      text: capture.content.split('\n')[index * 2].slice(0, 500), followingContext: { startLine: index * 2 + 2, endLine: index * 2 + 2,
        content: capture.content.split('\n')[index * 2 + 1].slice(0, 1000) } }));
    const shown = buildWebAnswerEvidence([capture], [observation({ sourceRef: capture.id, url: capture.url, observedKind: capture.kind, matches }, 'find')], new Set());

    assert(shown.reduce((sum, item) => sum + Array.from(item.content).length, 0) <= 12000);
    assert(shown.some(item => item.startLine === 2));
  });

  it('bounds the shown excerpts and never supplies full capture or display projections as fallback', () => {
    assert.deepEqual(buildWebAnswerEvidence([page], [], new Set()), []);
    assert.deepEqual(buildWebAnswerEvidence([page], [observation({ value: captureWindow(page) })], new Set()), []);

    const long = { ...page, content: '🌍'.repeat(15000) };
    const result = buildWebAnswerEvidence([long], Array.from({ length: 20 }, (_, index) => observation(captureWindow(long), String(index))), new Set());

    assert.equal(result.length, 1);
    assert(result.every(entry => Array.from(entry.content).length === 4000));
  });

  it('keeps distinct Unicode excerpts within the aggregate character and entry limits', () => {
    const pages = Array.from({ length: 24 }, (_, index) => ({ ...page, id: `unicode-${index}`, url: `https://example.com/${index}`,
      content: `${index} ${'🌍'.repeat(8000)}` }));
    const result = buildWebAnswerEvidence(pages, pages.map(capture => observation(captureWindow(capture))), new Set());

    assert(result.length <= 24);
    assert(result.every(entry => Array.from(entry.content).length <= 4000 && !/[\uD800-\uDBFF]$/u.test(entry.content)));
    assert.equal(result.reduce((total, entry) => total + Array.from(entry.content).length, 0), 24000);
  });

  it('does not borrow a quote from another page or from an unread part of the same capture', () => {
    const quote = 'A substantial exact quotation belonging to a different page, not this source.';
    const other = 'https://other.example.org/';
    const byUrl = new Map([[page.url, ['Navigation']], [other, [quote]]]);
    const answer = `“${quote}” [Source](${page.url})`;

    assert.deepEqual(findUnobservedWebQuotes(answer, [], new Set([page.url, other]), byUrl), [quote]);
    assert.deepEqual(findUnobservedWebQuotes(`${answer} [Other](${other})`, [], new Set([page.url, other]), byUrl), []);
    assert.deepEqual(findUnobservedWebQuotes(answer, [quote], new Set([page.url]), byUrl), []);
  });

  it('reserves evidence for each cited page before filling separate find passages within the same text budget', () => {
    const first = { ...page, content: Array.from({ length: 20 }, (_, index) => `Match ${index + 1}: ${'a'.repeat(480)}`).join('\n') };
    const second = { ...page, id: 'second', url: 'https://other.example.org/', content: 'b'.repeat(8000) };
    const matches = first.content.split('\n').map((text, index) => ({ line: index + 1, text }));
    const result = buildWebAnswerEvidence([first, second], [observation(captureWindow(second)),
    observation({ sourceRef: first.id, url: first.url, observedKind: first.kind, matches }, 'find')], new Set([first.url, second.url]));

    assert.equal(result.length, 21);
    assert.equal(result[0].sourceRef, first.id);
    assert.equal(result[1].sourceRef, second.id);
    assert.equal(result[1].content, 'b'.repeat(4000));
    assert(result.every(entry => Array.from(entry.content).length <= 4000));
    assert(result.reduce((sum, entry) => sum + Array.from(entry.content).length, 0) <= 24000);
    assert(result.filter(entry => entry.toolInvocationId === 'find').every(entry => entry.startLine === entry.endLine));
    assert(!result.some(entry => entry.content.includes('\nMatch')));
  });

  it('reserves bounded distinct source fragments for twelve cited pages without exceeding 24k characters', () => {
    const pages = Array.from({ length: 12 }, (_, index) => ({ ...page, id: String(index), url: `https://example.com/${index}`, content: '🌍'.repeat(8000) }));
    const result = buildWebAnswerEvidence(pages, pages.map(value => observation(captureWindow(value))), new Set(pages.map(value => value.url)));

    assert.equal(result.length, 12);
    assert.equal(new Set(result.map(entry => entry.sourceRef)).size, 12);
    assert(result.every(entry => Array.from(entry.content).length === 2000 && entry.startLine === 1 && entry.endLine === 1));
    assert.equal(result.reduce((sum, entry) => sum + Array.from(entry.content).length, 0), 24000);
  });
});
