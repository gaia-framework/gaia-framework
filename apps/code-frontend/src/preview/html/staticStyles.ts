import type { staticPage } from './staticHtml.ts';

const maxBytes = 256 * 1024;

export const escape = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// Keep CSS comparisons intact, but never emit an end tag from stylesheet text.
export const safeStyle = (css: string, media?: string) =>
  '<style' +
  (media ? ' media="' + escape(media) + '"' : '') +
  '>' +
  css.replace(/<(?=\/style|!--)/gi, String.raw`\3C `) +
  '</style>';

export function sectionUrl(fragment: string) {
  // A raw #fragment resolves against the parent application's URL inside srcdoc.
  return 'about:srcdoc#' + encodeURIComponent(fragment);
}

export async function styledPage(
  page: ReturnType<typeof staticPage>,
  load: (path: string, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
) {
  let { skipped } = page;
  let remaining = maxBytes;
  const styles: { css: string; size: number }[] = [];
  const encoder = new TextEncoder();
  for (const path of page.sheets) {
    signal.throwIfAborted();
    try {
      const css = await load(path, signal);
      signal.throwIfAborted();
      styles.push({ css, size: encoder.encode(css).length });
    } catch {
      signal.throwIfAborted();
      styles.push({ css: '', size: Infinity });
    }
  }
  const html = page.html.replace(/<style data-sheet="(\d+)"><\/style>/g, (_, index) => {
    const { sheet, media } = page.placements[Number(index)];
    const style = styles[sheet];
    if (style.size > remaining) {
      skipped++;
      return '';
    }
    remaining -= style.size;
    return safeStyle(style.css, media);
  });
  return { html, skipped };
}
