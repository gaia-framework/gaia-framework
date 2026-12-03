import assert from 'node:assert/strict';
import { projectWebModelResult } from './WebModelResult.js';
import { projectWebResultDisplay } from './WebResultDisplay.js';

describe('Managed web model navigation projection', () => {
  it('preserves shown evidence, canonical citation and every recorded handle while omitting duplicated outgoing URLs', () => {
    const result = { resultType: 'opened_page', sourceRef: 'capture', url: 'https://example.org/read',
      content: 'Actually shown paragraph.', startLine: 1, endLine: 80, totalLines: 100,
      links: Array.from({ length: 100 }, (_, index) => ({ id: `link_${index + 1}`,
        url: `https://example.org/a-long-recorded-target/${index}/` + 'x'.repeat(100), text: `Target ${index}` })),
      suggestedRelatedAction: { tool: 'web_follow_link', arguments: { sourceRef: 'capture', linkId: 'link_42' } } };
    const before = structuredClone(result);
    const projected = projectWebModelResult(result) as typeof result;

    assert.equal(projected.content, result.content);
    assert.equal(projected.url, result.url);
    assert.deepEqual(projected.links.map(({ id, text }) => ({ id, text })), result.links.map(({ id, text }) => ({ id, text })));
    assert(projected.links.every(link => !Object.hasOwn(link, 'url')));
    assert.deepEqual(projected.suggestedRelatedAction, result.suggestedRelatedAction);
    assert.deepEqual(result, before, 'The accepted observation and capture are never mutated');
    assert(JSON.stringify(projected).length < JSON.stringify(result).length / 2);
    assert.deepEqual(projectWebResultDisplay(projected), { sourceRef: 'capture', url: result.url,
      startLine: 1, endLine: 80, totalLines: 100, recordedLinkCount: 100 });
  });

  it('preserves search snippets, finds, failures and other tools without inferring an opened capture', () => {
    for (const value of [null, 'Other result', { resultType: 'search_discovery', results: [{ url: 'https://example.org/', snippet: 'Exact snippet.' }] },
      { sourceRef: 'capture', matches: [{ line: 1, text: 'Exact match.' }] }, { error: 'failed' }, { links: [{ id: 'link_1', url: 'https://example.org/' }] }]) {
      assert.equal(projectWebModelResult(value), value);
    }
  });

  it('keeps an unlabeled target discoverable using its recorded URL as navigation text', () => {
    const url = 'https://example.org/recorded-target';
    const projected = projectWebModelResult({ resultType: 'opened_page', links: [
        { id: 'link_1', url, text: '' }, { id: 'link_2', url },
      ] }) as { links: unknown[] };

    assert.deepEqual(projected.links, [{ id: 'link_1', text: url }, { id: 'link_2', text: url }]);
  });
});
