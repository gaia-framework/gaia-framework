import { invalid, pageSize } from './MicrosoftContent.js';

export function validatedPage(value: unknown, collection: string): string {
  if (typeof value !== 'string' || value.length > 8192) {
    throw invalid('Invalid Microsoft page token.');
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw invalid('Invalid Microsoft page token.');
  }

  if (
    url.origin !== 'https://graph.microsoft.com' ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== `/v1.0${collection}`
  ) {
    throw invalid('Microsoft page token belongs to another collection.');
  }

  return url.toString();
}

export function collectionPage(
  collection: string,
  parameters: URLSearchParams,
  args: Record<string, unknown>,
): string {
  if (args.pageToken === undefined) {
    return `${collection}?${parameters}`;
  }

  const previous = new URL(validatedPage(args.pageToken, collection));
  const url = new URL(`https://graph.microsoft.com/v1.0${collection}`);

  for (const name of ['$skiptoken', '$skip']) {
    const value = previous.searchParams.get(name);

    if (value !== null) url.searchParams.set(name, value);
  }

  for (const [name, value] of parameters) url.searchParams.set(name, value);

  url.searchParams.set('$top', String(pageSize(args)));

  return url.toString();
}
