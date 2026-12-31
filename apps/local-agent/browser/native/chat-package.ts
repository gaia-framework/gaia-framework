import { compile } from './compile.ts';
import { lstat, readFile } from 'node:fs/promises';

// Store uploads and unpacked chat builds must contain the same reviewed files.
// Never crawl a directory or package a previously loaded extension profile.
const icons = { 16: 'icon16.png', 32: 'icon32.png', 48: 'icon48.png', 128: 'icon128.png' };
const toolbar = [
  'extension/share.js',
  'extension/page.js',
  'extension/groups.js',
  'extension/capture.html',
  'extension/capture.js',
  'extension/chat.js',
  'extension/access.js',
];
const sources = [
  ...toolbar,
  'chat/approval.html',
  'chat/approval.js',
  'chat/options.html',
  'chat/options.css',
  'chat/options.js',
  ...Object.values(icons).map((name) => 'chat/' + name),
];

async function source(path: string) {
  if (path.endsWith('.js')) return compile(new URL('../' + path.slice(0, -3) + '.ts', import.meta.url));
  const url = new URL('../' + path, import.meta.url);
  if (!(await lstat(url)).isFile()) throw new Error('Expected a regular source file at ' + path);
  if (path.endsWith('.png')) return readFile(url);
  return Buffer.from((await readFile(url, 'utf8')).replaceAll('\r\n', '\n'));
}

export async function chatPackage(toolbarOnly = false) {
  const original = await source('extension/manifest.json');
  const base = JSON.parse(original.toString('utf8'));
  const manifest = {
    manifest_version: 3,
    name: 'GAIA Code · Connect from chat',
    version: '0.5.2',
    description:
      'Share selected tabs manually or opt in to connecting an approved tab for one GAIA Code turn.',
    minimum_chrome_version: base.minimum_chrome_version,
    icons,
    permissions: [...base.permissions, 'debugger', 'storage', 'alarms'],
    optional_host_permissions: ['https://*/*', 'http://127.0.0.1/*'],
    background: { service_worker: 'share.js', type: 'module' },
    action: { ...base.action, default_icon: icons },
    commands: base.commands,
    options_page: 'options.html',
  };
  const files: Record<string, Buffer> = {
    'manifest.json': toolbarOnly ? original : Buffer.from(JSON.stringify(manifest, null, 2) + '\n'),
  };
  for (const path of toolbarOnly ? toolbar : sources) {
    files[path.slice(path.lastIndexOf('/') + 1)] = await source(path);
  }
  return files;
}
