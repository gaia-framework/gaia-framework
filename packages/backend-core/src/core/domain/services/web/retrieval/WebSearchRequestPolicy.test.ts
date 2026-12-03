import assert from 'node:assert/strict';
import { parseWebSearchInput, readCanonicalWebSearchRequest } from './WebSearchRequestPolicy.js';

describe('Explicit managed search requests', () => {
  it('keeps independent defaults and normalizes the existing source filters', () => {
    assert.deepEqual(parseWebSearchInput({ query: ' terms ', language: ' DE ', filterByLanguage: false, includeDomains: ['EXAMPLE.ORG'] }),
      { query: 'terms', topic: 'general', searchDepth: 'basic', maxResults: 5, language: 'de', filterByLanguage: false, includeDomains: ['example.org'] });
  });

  it('allows a bounded parent handle with only a query, never default or filter overrides', () => {
    assert.deepEqual(parseWebSearchInput({ query: ' kürzer ', basedOnInvocationId: 'ti_original' }), { query: 'kürzer', basedOnInvocationId: 'ti_original' });

    for (const extra of [{ language: 'de' }, { topic: 'general' }, { maxResults: 3 }, { includeDomains: [] }, { filterByPublishedDate: false }]) {
      assert.throws(() => parseWebSearchInput({ query: 'terms', basedOnInvocationId: 'ti_original', ...extra }));
    }

    for (const basedOnInvocationId of ['', 'x'.repeat(201), ['ti_original'], 1, null]) {
      assert.throws(() => parseWebSearchInput({ query: 'terms', basedOnInvocationId }));
    }
  });

  it('does not invent defaults when reading an immutable effective request', () => {
    assert.equal(readCanonicalWebSearchRequest({ query: 'terms' }), undefined);
    assert.equal(readCanonicalWebSearchRequest({ query: 'terms', basedOnInvocationId: 'parent' }), undefined);

    const request = { query: 'terms', topic: 'news', searchDepth: 'advanced', maxResults: 3,
      language: 'de', filterByLanguage: true, includeDomains: [], filterByPublishedDate: false };

    assert.deepEqual(readCanonicalWebSearchRequest(request), request);
    assert.notEqual(readCanonicalWebSearchRequest(request)?.includeDomains, request.includeDomains);

    for (const invalid of [{ ...request, maxResults: 11 }, { ...request, startDate: '2026-02-30' },
    { ...request, filterByPublishedDate: true }, { ...request, extra: 'untrusted' }]) {
      assert.equal(readCanonicalWebSearchRequest(invalid), undefined);
    }
  });

  it('normalizes property ordering before the reservation fingerprint and preserves maximum bounded filters', () => {
    const first = parseWebSearchInput({ query: 'terms', maxResults: 3, language: 'DE', filterByLanguage: true });
    const reordered = parseWebSearchInput({ filterByLanguage: true, language: 'de', maxResults: 3, query: 'terms' });

    assert.equal(JSON.stringify(first), JSON.stringify(reordered));

    const hostname = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.org`;
    const maximum = { query: '\u0001'.repeat(400), topic: 'news', searchDepth: 'advanced', maxResults: 10,
      includeDomains: Array(10).fill(hostname), excludeDomains: Array(10).fill(hostname), language: 'a'.repeat(50),
      filterByLanguage: false, startDate: '2026-10-23', endDate: '2026-10-24', filterByPublishedDate: true };
    const parsed = readCanonicalWebSearchRequest(maximum);

    assert.deepEqual(parsed, maximum);
    assert(JSON.stringify(parsed).length < 12_000);
  });
});
