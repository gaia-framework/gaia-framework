import { nativeCodeLink } from '@gaia-framework/code-preview-client';

/** Pass only the opaque session ID. The destination authenticates independently. */
export function codeLink(origin: string, id: string) {
  if (!origin || !nativeCodeLink(id)) return;
  try {
    const url = new URL(origin);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return;
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
      return;
    url.searchParams.set('session', id);
    return url.href;
  } catch {
    return undefined;
  }
}
