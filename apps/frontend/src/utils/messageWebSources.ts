import type { MessageWebSource, MessageWebSources } from '@gaia-framework/browser-sdk';

interface ViewableSource {
  url: string;
  title?: string;
  faviconUrl?: string;
  domain: string;
  observedKind: MessageWebSource['observedKind'];
  citedInAnswer: boolean;
}

export function getViewableWebSources(metadata?: MessageWebSources): ViewableSource[] {
  if (metadata?.version !== 1 || !Array.isArray(metadata.entries)) return [];

  const pages = new Map<string, [ViewableSource, ...ViewableSource[]]>();

  for (const entry of metadata.entries) {
    const source = viewableSource(entry);

    if (!source) continue;

    const pageUrl = new URL(source.url);

    pageUrl.hash = '';

    const group = pages.get(pageUrl.href);

    if (group) group.push(source);
    else pages.set(pageUrl.href, [source]);
  }

  return Array.from(pages.values(), summarizePage)
    .sort((left, right) => Number(right.citedInAnswer) - Number(left.citedInAnswer));
}

function viewableSource(source: MessageWebSource): ViewableSource | undefined {
  if (!source || typeof source.url !== 'string'
    || Array.from(source.url).some(character => (character.codePointAt(0) ?? 0) <= 32 || character.codePointAt(0) === 127)) return;

  try {
    const url = new URL(source.url);

    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;

    if (!['search_result', 'extracted_page'].includes(source.observedKind)) return;

    const faviconUrl = safeFaviconUrl(source.faviconUrl);

    return { url: url.href, title: typeof source.title === 'string' ? source.title.trim() : undefined,
      ...(faviconUrl ? { faviconUrl } : {}),
      domain: url.hostname, observedKind: source.observedKind, citedInAnswer: Boolean(source.citedInAnswer) };
  } catch {
    return;
  }
}

function summarizePage(group: readonly [ViewableSource, ...ViewableSource[]]): ViewableSource {
  const opened = group.find(source => source.observedKind === 'extracted_page');
  const titled = group.filter(hasDescriptiveTitle);
  const title = titled.find(source => source.observedKind === 'extracted_page')?.title ?? titled[0]?.title;
  const faviconUrl = group.find(source => source.observedKind === 'extracted_page' && source.faviconUrl)?.faviconUrl
    ?? group.find(source => source.faviconUrl)?.faviconUrl;

  return { ...(opened ?? group[0]), title, ...(faviconUrl ? { faviconUrl } : {}),
    citedInAnswer: group.some(source => source.citedInAnswer) };
}

/** Passive image loads have a stricter boundary than user-activated source links. */
function safeFaviconUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 2048
    || Array.from(value).some(character => /\s/u.test(character) || (character.codePointAt(0) ?? 0) < 32 || character.codePointAt(0) === 127)) return undefined;

  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    const isAddress = /^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':');
    const isPrivateName = !hostname.includes('.') || /\.(?:localhost|local|internal|test|invalid|onion)$/.test(hostname);

    if (url.protocol !== 'https:' || url.username || url.password || url.port || isAddress || isPrivateName) return undefined;

    if ([...url.searchParams.keys()].some(key => /(?:^(?:sig|key)$|token|secret|password|signature|credential|api[-_]?key|authorization|x-amz-|x-goog-)/i.test(key))) return undefined;

    url.hash = '';

    return url.href;
  } catch {
    return undefined;
  }
}

function hasDescriptiveTitle(source: ViewableSource): boolean {
  if (!source.title || source.title.toLowerCase() === source.domain.toLowerCase()) return false;

  try {
    return !['https:', 'http:'].includes(new URL(source.title).protocol);
  } catch {
    return true;
  }
}

export const hasViewableWebSources = (message?: { webSources?: MessageWebSources } | null): boolean => (
  getViewableWebSources(message?.webSources).length > 0
);
