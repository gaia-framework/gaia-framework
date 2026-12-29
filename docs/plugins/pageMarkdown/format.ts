import {parse, postprocess, preprocess} from 'micromark';
import {decodeString} from 'micromark-util-decode-string';

export type ConfigSetting = {
  path: string;
  type: string;
  presence: string;
  description?: string;
  core?: unknown;
  emptyConfig?: unknown;
  stock?: unknown;
  stockItems?: unknown[];
  conditions?: string[];
};

function inlineCode(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const fence = '`'.repeat(1 + Math.max(0, ...runs.map(run => run.length)));
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return fence + pad + text + pad + fence;
}

function settingMarkdown(entry: ConfigSetting): string {
  const bundledOnly = entry.presence === 'Stock only';
  const stock = entry.stockItems ?? entry.stock;
  const coreDefault = bundledOnly ? 'Outside the typed schema' : 'No field default';
  const lines = [
    '### ' + inlineCode(entry.path),
    '',
    ...(entry.description ? [entry.description, ''] : []),
    '- Type: ' + inlineCode(entry.type),
    '- Presence: ' + (bundledOnly ? 'Bundled YAML only' : entry.presence),
    '- Core default: ' + (entry.core === undefined ? coreDefault : inlineCode(JSON.stringify(entry.core))),
    '- Bundled backend YAML: ' + (stock === undefined ? 'Omitted' : inlineCode(JSON.stringify(stock))),
  ];
  if (entry.emptyConfig !== undefined) {
    lines.push('- With an empty configuration: ' + inlineCode(JSON.stringify(entry.emptyConfig)));
  }
  if (entry.conditions?.length) {
    lines.push('', 'Conditional validation:', '', ...entry.conditions.map(rule => '- ' + rule));
  }
  return lines.join('\n');
}

/** Keep authored formatting by editing the parser's source ranges, never code samples. */
export function formatDocument(
  source: string,
  title: string,
  resolveDestination: (destination: string) => string,
  settings?: readonly ConfigSetting[],
): string {
  const body = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
    .replace(/^---[ \t]*\n(?:[^\n]*\n)*?---[ \t]*(?:\n|$)/, '');
  const events = postprocess(parse().document().write(preprocess()(body, undefined, true)));
  const parts: string[] = [];
  let cursor = 0;
  let hasTitle = false;
  for (const [phase, token] of events) {
    if (phase !== 'enter' || token.start.offset < cursor) continue;
    const value = body.slice(token.start.offset, token.end.offset);
    let replacement: string;
    switch (token.type) {
      case 'atxHeading':
        if (/^#(?:\s|$)/.test(value)) hasTitle = true;
        continue;
      case 'setextHeadingLineSequence':
        if (value.startsWith('=')) hasTitle = true;
        continue;
      case 'resourceDestinationString':
      case 'definitionDestinationString': {
        const url = decodeString(value);
        const resolved = resolveDestination(url);
        if (resolved === url) continue;
        // Keep link titles and angle delimiters in place. Escaped parentheses are
        // significant in bare Markdown destinations, even in a valid absolute URL.
        replacement = body[token.start.offset - 1] === '<'
          ? resolved
          : resolved.replace(/[()\\]/g, '\\$&');
        break;
      }
      case 'paragraph':
        // MDX declarations form their own blocks. Words such as "import the
        // optional SDK" within ordinary prose must remain in the copied article.
        if (!/^import\s+(?:["'{*]|[\w$]+(?:\s*,|\s+from\s*["']))/.test(value) &&
            !/^export\s+(?:default\b|(?:const|let|var|class|function)\s|\{|\*\s+from\s)/.test(value)) continue;
        replacement = '';
        break;
      case 'htmlFlow':
        if (!/^<ConfigReference\s*\/>$/.test(value.trim())) continue;
        if (!settings) throw new Error('The configuration reference requires the generated settings.');
        replacement = settings.map(settingMarkdown).join('\n\n');
        break;
      default:
        continue;
    }
    parts.push(body.slice(cursor, token.start.offset), replacement);
    cursor = token.end.offset;
  }
  parts.push(body.slice(cursor));
  const markdown = parts.join('').replace(/^(?:[ \t]*\n)+|\n+$/g, '');
  return (hasTitle ? '' : '# ' + title + '\n\n') + markdown + '\n';
}
