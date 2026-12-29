import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { destination } from '../links.ts';
import { escape, safeStyle, sectionUrl } from './staticStyles.ts';

const tags = new Set(
  (
    'a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup ' +
    'data dd del details dfn div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 ' +
    'header hgroup hr i img input ins kbd label legend li main mark menu nav ol optgroup option ' +
    'p pre progress q rp rt ruby s samp section select small span strong sub summary sup table ' +
    'tbody td tfoot th thead time tr u ul var wbr'
  ).split(' '),
);
const omit = new Set([
  'script',
  'noscript',
  'iframe',
  'object',
  'embed',
  'template',
  'audio',
  'video',
  'canvas',
  'title',
  'base',
  'meta',
  'link',
]);
const standalone = new Set(['br', 'col', 'hr', 'img', 'input', 'wbr']);
const fields = new Set(
  'alt checked class colspan dir height hidden id lang open placeholder role rowspan scope selected start style title value width'.split(
    ' ',
  ),
);

const policy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'";
const maxSheets = 4;

// Parse without a live DOM so even speculative loading cannot send a request.
// Only reconstructed HTML is passed to a sandboxed, opaque-origin srcdoc frame.
export function staticPage(path: string, source: string) {
  const links = new Map<string, string>();
  const sheets = new Map<string, number>();
  const placements: { sheet: number; media?: string }[] = [];
  const anchors = new Set<string>();
  let skipped = 0;
  let hasScript = false;
  let hasContent = false;
  const document = parse(source);
  function stylesheet(node: DefaultTreeAdapterMap['element']) {
    const rel = node.attrs.find((a) => a.name === 'rel')?.value;
    const href = node.attrs.find((a) => a.name === 'href')?.value;
    if (
      rel?.trim().toLowerCase() !== 'stylesheet' ||
      !href ||
      node.attrs.some((a) => a.name === 'disabled')
    )
      return '';
    const dest = destination(path, href);
    // Only a top-level entry has an unambiguous repository root. Even then
    // read the normalized file through the task, never the web server.
    const ambiguousRoot = href.startsWith('/') && path.includes('/');
    if (
      ambiguousRoot ||
      /^%2f/i.test(href) ||
      dest?.kind !== 'workspace' ||
      !/\.css$/i.test(dest.path) ||
      (sheets.size >= maxSheets && !sheets.has(dest.path))
    ) {
      skipped++;
      return '';
    }
    // Repeating a link after an inline style is meaningful to the cascade.
    // Read each file once, then insert it at each original position.
    const sheet = sheets.get(dest.path) ?? sheets.size;
    sheets.set(dest.path, sheet);
    placements.push({ sheet, media: node.attrs.find((a) => a.name === 'media')?.value });
    return '<style data-sheet="' + (placements.length - 1) + '"></style>';
  }

  function anchorLink(node: DefaultTreeAdapterMap['element'], value: string) {
    const target = destination(path, value);
    if (target?.kind !== 'workspace') return '';
    if (target.path === path) return ' href="' + escape(sectionUrl(target.fragment ?? '')) + '"';

    const key = target.path + (target.fragment ? '#' + target.fragment : '');
    links.set(key, value);
    return node.attrs.some((a) => a.name === 'title') ? '' : ' title="Open via Linked files · ' + escape(key) + '"';
  }

  function safeAttribute(tag: string, name: string, value: string) {
    const inlinePicture =
      tag === 'img' &&
      name === 'src' &&
      /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(value);
    const inputType =
      tag === 'input' && name === 'type' && /^(checkbox|radio|button|range|number)$/i.test(value);
    return fields.has(name) || /^(aria|data)-[a-z0-9_-]+$/.test(name) || inlinePicture || inputType;
  }

  function attributesFor(node: DefaultTreeAdapterMap['element']) {
    const tag = node.tagName;
    let attributes = '';
    for (const { name, value } of node.attrs) {
      if (name === 'id') anchors.add(value);
      if (tag === 'a' && name === 'name' && !node.attrs.some((a) => a.name === 'id')) {
        anchors.add(value);
        attributes += ' id="' + escape(value) + '"';
      }
      if (tag === 'a' && name === 'href') attributes += anchorLink(node, value);
      if (safeAttribute(tag, name, value)) attributes += ' ' + name + '="' + escape(value) + '"';
    }
    if (['button', 'input', 'select'].includes(tag)) attributes += ' disabled';
    return attributes;
  }

  function render(node: DefaultTreeAdapterMap['node'], depth: number): string {
    if (depth > 100) throw new Error('This page is nested too deeply for a static preview.');
    if ('value' in node) {
      if (node.value.trim()) hasContent = true;
      return escape(node.value);
    }
    if (!('childNodes' in node)) return '';
    const children = () => node.childNodes.map((child) => render(child, depth + 1)).join('');
    if (!('tagName' in node)) return children();
    return renderElement(node, children);
  }

  function renderElement(node: DefaultTreeAdapterMap['element'], children: () => string) {
    const tag = node.tagName;
    if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
    if (tag === 'link') return stylesheet(node);
    if (tag === 'script') hasScript = true;
    if (omit.has(tag)) return '';
    if (tag === 'style') {
      const css = node.childNodes.map((child) => ('value' in child ? child.value : '')).join('');
      return safeStyle(css, node.attrs.find((a) => a.name === 'media')?.value);
    }
    if (!tags.has(tag) && !['html', 'head', 'body'].includes(tag)) return children();
    if (['img', 'input', 'button', 'select', 'textarea', 'progress'].includes(tag)) hasContent = true;

    const attributes = attributesFor(node);
    const start = '<' + tag + attributes + '>';
    const head =
      tag === 'head'
        ? '<meta http-equiv="Content-Security-Policy" content="' +
          policy +
          '"><meta name="referrer" content="no-referrer">'
        : '';
    return standalone.has(tag) ? start : start + head + children() + '</' + tag + '>';
  }
  return {
    html: '<!doctype html>' + render(document, 0),
    scriptOnly: hasScript && !hasContent,
    links: Array.from(links),
    sheets: Array.from(sheets.keys()),
    placements,
    anchors: Array.from(anchors),
    skipped,
  };
}
