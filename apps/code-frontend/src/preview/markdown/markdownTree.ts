import type { Nodes, Root } from 'hast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';

// Parse plain Markdown only. Raw HTML, MDX evaluation and embedded imports are disabled.
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { allowDangerousHtml: false });

function label(node: Nodes): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'element' && node.tagName === 'img') return String(node.properties.alt ?? '');
  return 'children' in node ? node.children.map(label).join('') : '';
}

function uniqueHeading() {
  const used = new Map<string, number>();
  return (text: string) => {
    const base = text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    let next = used.get(base) ?? 0;
    let id = base;
    while (used.has(id)) id = base + '-' + ++next;
    used.set(base, next);
    used.set(id, 0);
    return id;
  };
}

export function markdownTree(text: string): Root {
  const tree = parser.runSync(parser.parse(text));
  const heading = uniqueHeading();
  function prepare(node: Nodes, depth: number) {
    if (depth > 100) throw new Error('This document is too deeply nested to preview.');
    // Offset metadata dominates the structured clone of a long Markdown file.
    delete node.position;
    if ('children' in node) for (const child of node.children) prepare(child, depth + 1);
    if (node.type === 'element' && /^h[1-6]$/.test(node.tagName)) {
      node.properties.dataHeading = heading(label(node));
    }
  }
  prepare(tree, 0);
  return tree;
}
