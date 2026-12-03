import { describe, expect, it } from 'vitest';
import type { MessageWebSource, MessageWebSources } from '@gaia-framework/browser-sdk';
import { getViewableWebSources } from './messageWebSources';

const pageUrl = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
const search: MessageWebSource = {
  sourceRef: 'search-capture', toolInvocationId: 'search', url: pageUrl,
  title: 'Array.prototype.map() - JavaScript | MDN', observedKind: 'search_result',
  observedAt: '2026-10-24T12:00:00Z', citedInAnswer: true,
};
const opened: MessageWebSource = {
  ...search, sourceRef: 'opened-capture', toolInvocationId: 'open', title: undefined,
  observedKind: 'extracted_page', observedAt: '2026-10-24T12:01:00Z', citedInAnswer: false,
};
const metadata = (...entries: MessageWebSource[]): MessageWebSources => ({ version: 1, entries });

describe('page summaries for saved web sources', () => {
  it('retains a recorded search icon when extraction has none and prefers a valid opened icon', () => {
    const faviconUrl = 'https://developer.mozilla.org/favicon.ico';
    const discovery = { ...search, faviconUrl };

    expect(getViewableWebSources(metadata(discovery, opened))[0]).toMatchObject({
      faviconUrl, observedKind: 'extracted_page', title: search.title,
    });
    expect(getViewableWebSources(metadata(opened, discovery))[0].faviconUrl).toBe(faviconUrl);
    expect(getViewableWebSources(metadata(discovery, { ...opened, faviconUrl: 'https://cdn.mozilla.org/icon.png' }))[0].faviconUrl)
      .toBe('https://cdn.mozilla.org/icon.png');
    expect(getViewableWebSources(metadata(discovery, { ...opened, faviconUrl: 'data:image/png;base64,AAAA' }))[0].faviconUrl).toBe(faviconUrl);
  });

  it.each([
    undefined, '', '/favicon.ico', 'http://example.com/icon', 'javascript:alert(1)', 'data:image/png;base64,AAAA',
    'https://user:secret@example.com/icon', 'https://127.0.0.1/icon', 'https://[::1]/icon', 'https://2130706433/icon',
    'https://printer.local./icon', 'https://metadata.google.internal/icon', 'https://localhost/icon',
    'https://example.com:80/icon', 'https://example.com:8443/icon', 'https://example.com/icon?token=secret',
    ' https://example.com/icon', 'https://example.com/icon\n', 'https://example.com/' + 'a'.repeat(2048),
  ])('keeps the source page but drops an unsafe or missing icon: %j', faviconUrl => {
    const sources = getViewableWebSources(metadata({ ...opened, faviconUrl }));

    expect(sources).toHaveLength(1);
    expect(sources[0].url).toBe(pageUrl);
    expect(sources[0].observedKind).toBe('extracted_page');
    expect(sources[0]).not.toHaveProperty('faviconUrl');
  });

  it.each([
    { order: 'search first', entries: [search, opened] },
    { order: 'opened first', entries: [opened, search] },
  ])('combines discovery and opening with $order', ({ entries }) => {
    const sources = getViewableWebSources(metadata(...entries));

    expect(sources).toEqual([{ url: pageUrl, domain: 'developer.mozilla.org', title: search.title,
      observedKind: 'extracted_page', citedInAnswer: true }]);
    expect(entries[0].sourceRef).not.toBe(entries[1].sourceRef);
    expect(opened.title).toBeUndefined();
    expect(opened.citedInAnswer).toBe(false);
  });

  it('prefers a descriptive opened title even after an untitled opening was grouped first', () => {
    const sources = getViewableWebSources(metadata(opened, search, {
      ...opened, sourceRef: 'refresh', title: '  Array map reference  ',
    }));

    expect(sources).toHaveLength(1);
    expect(sources[0].title).toBe('Array map reference');
  });

  it.each([
    undefined, '', '  ', 'developer.mozilla.org', 'DEVELOPER.MOZILLA.ORG', pageUrl,
    `${pageUrl}#placeholder`, `${pageUrl.replace('developer.mozilla.org', 'DEVELOPER.MOZILLA.ORG:443')}#placeholder`,
  ])('retains the descriptive search title when the opened title is %j', title => {
    const sources = metadata(search, { ...opened, title });
    const original = structuredClone(sources);

    expect(getViewableWebSources(sources)[0].title).toBe(search.title);
    expect(sources).toEqual(original);
  });

  it.each(['DEVELOPER.MOZILLA.ORG', `${pageUrl.replace('developer.mozilla.org', 'DEVELOPER.MOZILLA.ORG:443')}#placeholder`])(
    'falls back to the domain when the only title is %j', title => {
      const sources = getViewableWebSources(metadata({ ...opened, title }));

      expect(sources[0].title).toBeUndefined();
      expect(sources[0].domain).toBe('developer.mozilla.org');
    },
  );

  it('groups normalized URLs and page fragments while keeping the opened destination', () => {
    const sources = getViewableWebSources(metadata(
      { ...search, url: `${pageUrl.replace('developer.mozilla.org', 'DEVELOPER.MOZILLA.ORG:443')}#parameters` },
      { ...opened, url: `${pageUrl}#description` },
    ));

    expect(sources).toHaveLength(1);
    expect(sources[0].url).toBe(`${pageUrl}#description`);
    expect(sources[0].observedKind).toBe('extracted_page');
  });

  it('keeps distinct paths, query strings and protocols separate even when titles or references match', () => {
    const urls = [pageUrl, `${pageUrl}?language=en`, `${pageUrl}?language=de`, `${pageUrl}/`, pageUrl.replace('https:', 'http:')];

    expect(getViewableWebSources(metadata(...urls.map(url => ({ ...search, url }))))).toHaveLength(urls.length);
  });

  it('sorts by citation after grouping and retains search-only pages as search results', () => {
    const sources = getViewableWebSources(metadata(
      { ...search, url: 'https://other.example/', citedInAnswer: false },
      { ...search, citedInAnswer: false },
      { ...opened, citedInAnswer: true },
    ));

    expect(sources.map(source => [source.url, source.observedKind, source.citedInAnswer]))
      .toEqual([[pageUrl, 'extracted_page', true], ['https://other.example/', 'search_result', false]]);
  });

  it('drops unsafe observations before grouping and tolerates missing titles without inventing one', () => {
    const sources = getViewableWebSources(metadata(
      { ...search, url: 'https://user:secret@developer.mozilla.org/' },
      { ...search, url: 'javascript:alert(1)' },
      { ...search, url: `${pageUrl}\n` },
      { ...search, title: '  ' },
      opened,
    ));

    expect(sources).toHaveLength(1);
    expect(sources[0].title).toBeUndefined();
    expect(sources[0].domain).toBe('developer.mozilla.org');
  });
});
