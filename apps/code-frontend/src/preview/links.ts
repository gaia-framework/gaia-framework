export type FileMode = 'preview' | 'source' | 'changes';

export function previewKind(path: string) {
  if (/\.(md|markdown|mdown|mkd|mdx)$/i.test(path)) return 'markdown';
  if (/\.html?$/i.test(path)) return 'html';
}

export type Destination =
  { kind: 'workspace'; path: string; fragment?: string } | { kind: 'external'; url: string };

const unsafe = /[\\:\p{Cc}]/u;

function externalLink(href: string): Destination | undefined {
  try {
    const url = new URL(href);
    if (!url.username && !url.password) return { kind: 'external', url: url.href };
  } catch {
    return undefined;
  }
}

function resolvePath(current: string, path: string) {
  if (unsafe.test(path) || path.startsWith('//') || path.endsWith('/')) return;
  const parts = path.startsWith('/') ? [] : current.split('/').slice(0, -1);
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment.trim().toLowerCase() === '.git') return;
    if (segment === '..') {
      if (!parts.length) return;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  const target = parts.join('/');
  if (target && target.length <= 511) return target;
}

// Paths belong to the selected task. Never resolve a repository link against the web app's URL.
export function destination(current: string, href?: string): Destination | undefined {
  if (!href?.trim() || href !== href.trim()) return;
  if (/^https?:\/\//i.test(href)) return externalLink(href);
  const hash = href.indexOf('#');
  const reference = hash < 0 ? href : href.slice(0, hash);
  const anchor = hash < 0 ? '' : href.slice(hash + 1);
  try {
    const path = decodeURIComponent(reference.split('?')[0]);
    const fragment = anchor ? decodeURIComponent(anchor) : undefined;
    if (!path) return hash >= 0 ? { kind: 'workspace', path: current, fragment } : undefined;
    const target = resolvePath(current, path);
    if (target) return { kind: 'workspace', path: target, fragment };
  } catch {
    // A malformed escape sequence is displayed as text.
  }
}
