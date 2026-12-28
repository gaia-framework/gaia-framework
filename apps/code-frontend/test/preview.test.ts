import assert from 'node:assert/strict';
import test from 'node:test';
import { turnBlocks } from '../../../packages/code-preview-client/src/activity/TurnBlocks.ts';
import { destination, previewKind } from '../src/preview/links.ts';
import { markdownTree } from '../src/preview/markdown/markdownTree.ts';
import { staticPage } from '../src/preview/html/staticHtml.ts';
import { sectionUrl, styledPage } from '../src/preview/html/staticStyles.ts';

test('copyable examples preserve indentation, internal CRLF, blank lines and literal markup', () => {
  const ticks = '\x60'.repeat(3);
  const body = '\tconst html = "<button>**literal**</button>";  \r\n\tlog(html);\r\n';
  const source = ['Example', ticks + 'ts title=example', body, ticks, '', 'Done.'].join('\r\n');

  assert.deepEqual(turnBlocks(source), [
    { kind: 'text', text: 'Example' },
    { kind: 'code', text: body, language: 'ts' },
    { kind: 'text', text: 'Done.' },
  ]);
});

test('only complete examples expose actions and a shorter nested fence stays literal', () => {
  const ticks = '\x60'.repeat(3);
  const outer = ticks + '\x60';
  const nested = [ticks + 'js', 'log(5)', ticks].join('\n');
  const partial = '~~~ts\nconst unfinished =';
  const source = [outer + 'md', nested, outer, '~~~sh', 'run', '~~~', partial].join('\n');

  assert.deepEqual(turnBlocks(source), [
    { kind: 'code', language: 'md', text: nested },
    { kind: 'code', language: 'sh', text: 'run' },
    { kind: 'text', text: partial },
  ]);
});

test('script-only app entries get a launch hint without executing scripts', () => {
  const source =
    '<title>My app</title><style>body{margin:0}</style><div id="root"></div><script src="/app.js"></script>';
  const page = staticPage('index.html', source);
  assert.equal(page.scriptOnly, true);
  assert.doesNotMatch(page.html, /script|app\.js/i);
  assert.equal(staticPage('index.html', source + '<h1>Welcome</h1>').scriptOnly, false);
  assert.equal(staticPage('index.html', '<div></div>').scriptOnly, false);
});

test('Markdown headings get stable in-document IDs and GFM stays static', () => {
  const tree = markdownTree(
    [
      '# Café **guide**!',
      '# Café guide',
      '## Café guide-1',
      '### Café guide',
      '',
      '- [x] Ready',
      '',
      '| Title | Quantity |',
      '| --- | ---: |',
      '| Example | 7 |',
      '',
      '<script>window.unsafe = true</script>',
    ].join('\n'),
  );
  const headings = tree.children.flatMap((item) =>
    item.type === 'element' && item.properties.dataHeading ? [item.properties.dataHeading] : [],
  );
  assert.deepEqual(headings, ['café-guide', 'café-guide-1', 'café-guide-1-1', 'café-guide-2']);
  const data = JSON.stringify(tree);
  assert.match(data, /"tagName":"table"/);
  assert.match(data, /"checked":true/);
  assert.match(data, /"disabled":true/);
  assert.doesNotMatch(data, /window.unsafe|"position":/);
});

test('HTML fragments stay inside srcdoc and linked files preserve distinct sections', () => {
  const page = staticPage(
    'docs/file.html',
    [
      '<a href="#print%20info">Print</a><section id="print info">Notes</section>',
      '<a name="legacy"></a><a href="file.html#legacy">Top</a>',
      '<a href="../notes.md#first">First</a><a href="../notes.md#second">Second</a>',
    ].join(''),
  );
  assert.ok(page.html.includes('href="' + sectionUrl('print info') + '"'));
  assert.ok(page.html.includes('href="about:srcdoc#legacy"'));
  assert.deepEqual(page.anchors, ['print info', 'legacy']);
  assert.deepEqual(page.links, [
    ['notes.md#first', '../notes.md#first'],
    ['notes.md#second', '../notes.md#second'],
  ]);
});

test('repeated stylesheets are read once and applied at every location with the original media', async () => {
  const page = staticPage(
    'demo.html',
    [
      '<link rel="stylesheet" href="theme.css">',
      '<style media="print">body{color:red}</style>',
      '<link rel="stylesheet" media="screen" href="theme.css?v=3">',
      '<link rel="stylesheet" disabled href="disabled.css">',
    ].join(''),
  );
  const reads: string[] = [];
  const css = 'body{color:blue}';
  const result = await styledPage(
    page,
    async (file) => {
      reads.push(file);
      return css;
    },
    new AbortController().signal,
  );
  assert.deepEqual(reads, ['theme.css']);
  assert.ok(
    result.html.includes(
      '<style>' +
        css +
        '</style><style media="print">body{color:red}</style><style media="screen">' +
        css +
        '</style>',
    ),
  );
  const large = await styledPage(page, async () => 'a'.repeat(131073), new AbortController().signal);
  assert.equal(large.skipped, 1);
});

test('document views use source for scripts and unsupported file types', () => {
  assert.equal(previewKind('Release.MD'), 'markdown');
  assert.equal(previewKind('index.htm'), 'html');
  assert.equal(previewKind('template.html.js'), undefined);
  assert.equal(previewKind('page.MDX'), 'markdown');
  assert.equal(previewKind('page.mdx.js'), undefined);
});

test('document links resolve within the task and preserve local fragments', () => {
  const resolve = (ref: string) => destination('guide/README.md', ref);
  assert.deepEqual(resolve('../Team%20Notes.md#next'), {
    kind: 'workspace',
    path: 'Team Notes.md',
    fragment: 'next',
  });
  assert.deepEqual(resolve('#roadmap'), { kind: 'workspace', path: 'guide/README.md', fragment: 'roadmap' });
  assert.deepEqual(resolve('#'), { kind: 'workspace', path: 'guide/README.md', fragment: undefined });
  assert.equal(resolve('https://example.org/notes')?.kind, 'external');
  for (const path of [
    '../../test.md',
    '%2e%2e/%2e%2e/notes',
    'file:///tmp/readme',
    '//host/file',
    '%2F%2Fhost/test',
    'a%5Cb',
    'data:text/plain,test',
    '/.git/config',
    'https://user@example.org/',
    '%zz',
  ]) {
    assert.equal(resolve(path), undefined, path);
  }
});

test('the static frame preserves headings, style and text without active resources', () => {
  const page = staticPage(
    'index.html',
    [
      '<meta http-equiv="refresh" content="2"><link rel="preconnect" href="https://example.org">',
      '<title>Sample</title><style>h1{color:red}</style>',
      '<h1 id="title">A &amp; B</h1><img alt="Product" src="cover.jpg">',
      '<script>console.log(42)</script><form><input type="text"></form>',
      '<a href="./README.md">Read me</a><iframe src="embed.html"></iframe>',
    ].join(''),
  );
  assert.match(page.html, /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/);
  assert.ok(page.html.includes("default-src 'none'"));
  assert.ok(page.html.includes('<h1 id="title">A &amp; B</h1>'));
  assert.ok(page.html.includes('<style>h1{color:red}</style>'));
  assert.doesNotMatch(page.html, /refresh|<link|<form|<script|<iframe|href=|src=/);
  assert.ok(page.html.includes('<input disabled>'));
  assert.deepEqual(page.links, [['README.md', './README.md']]);
});

test('root HTML can use a root stylesheet without resolving to the host origin', () => {
  const styles = [
    '/style.css',
    '/assets/base.css?v=1',
    '//outside.test/file.css',
    '/../outside.css',
    '%2foutside.css',
  ];
  const links = styles.map((href) => '<link rel="stylesheet" href="' + href + '">').join('');
  const page = staticPage('index.html', links);
  assert.deepEqual(page.sheets, ['style.css', 'assets/base.css']);
  assert.equal(page.skipped, 3);
  assert.deepEqual(staticPage('nested/index.html', links).sheets, []);
  assert.doesNotMatch(page.html, /href=|outside/);
});

test('stylesheet reads are relative, bounded and applied in source order', async () => {
  const paths = [
    '../styles/theme.css?v=2',
    './local.css',
    '../styles/theme.css',
    'https://example.org/ext.css',
    '/root.css',
    '../../other.css',
    'data.txt',
    'one.css',
    'two.css',
    'three.css',
  ];
  const page = staticPage(
    'docs/index.html',
    paths.map((href) => '<link rel="stylesheet" href="' + href + '">').join(''),
  );
  assert.deepEqual(page.sheets, ['styles/theme.css', 'docs/local.css', 'docs/one.css', 'docs/two.css']);
  const { html } = await styledPage(
    page,
    async (path) => {
      if (path.endsWith('one.css')) return 'a'.repeat(256 * 1024);
      if (path.endsWith('two.css')) throw Error('unavailable');
      return path;
    },
    new AbortController().signal,
  );
  assert.ok(html.includes('<style>styles/theme.css</style><style>docs/local.css</style>'));
  assert.ok(html.length < 1500);
});

test('superseded stylesheet requests stop before reading the next file', async () => {
  const page = staticPage(
    'index.html',
    '<link rel="stylesheet" href="one.css"><link rel="stylesheet" href="two.css">',
  );
  const abort = new AbortController();
  const reads: string[] = [];
  await assert.rejects(
    styledPage(
      page,
      async (path) => {
        reads.push(path);
        abort.abort();
        return 'body{}';
      },
      abort.signal,
    ),
    { name: 'AbortError' },
  );
  assert.deepEqual(reads, ['one.css']);
});

test('responsive CSS retains range queries without introducing active markup', async () => {
  const page = staticPage('index.html', '<link rel="stylesheet" href="theme.css">');
  const query = '@media (width < 500px) { article { display: block } }';
  const { html } = await styledPage(
    page,
    async () => query + ' /* </STYLE><span>Not page content</span> */',
    new AbortController().signal,
  );
  assert.ok(html.includes(query));
  assert.equal(html.match(/<\/style>/gi)?.length, 1);
});
