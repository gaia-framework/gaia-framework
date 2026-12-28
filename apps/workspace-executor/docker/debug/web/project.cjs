// HTML entries run as multi-module applications. The operator may bake
// route, module aliases and an optional local API into the debug image.
const { tmpdir } = require('node:os');
const { projectPath } = require('./paths.cjs');
const { mkdtemp, readFile, symlink } = require('node:fs/promises');
const { dirname, resolve, relative, basename } = require('node:path');
const { SourceMapConsumer } = require('source-map-js');

function location(root, file) {
  const absolute = projectPath(file);
  const path = relative(root, absolute);
  return path.startsWith('../') ? '/@fs/' + absolute : '/' + path;
}

function escaped(value) {
  return value.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
}

async function start(entry, routes = [], readService) {
  const { createServer } = await import('vite');
  const root = dirname(projectPath(entry));
  const configs = await readFile('/opt/web/projects.json', 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const config = JSON.parse(configs)[entry] ?? {};
  await symlink('/opt/web/node_modules', '/work/node_modules', 'dir');
  const alias = Object.entries(config.alias ?? {}).map(([find, path]) => ({
    find: new RegExp('^' + escaped(find) + '$'),
    replacement: projectPath(path),
  }));

  const logger = (message) => process.stderr.write(String(message).slice(0, 1000) + '\n');
  const server = await createServer({
    root,
    configFile: false,
    envDir: false,
    clearScreen: false,
    cacheDir: await mkdtemp(resolve(tmpdir(), 'gaia-vite-')),
    customLogger: {
      info() {},
      warn: logger,
      warnOnce: logger,
      error: logger,
      clearScreen() {},
      hasErrorLogged: () => false,
      hasWarned: false,
    },
    resolve: { alias },
    optimizeDeps: {
      noDiscovery: true,
      include: config.include ?? ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    },
    server: {
      host: '127.0.0.1',
      port: 0,
      hmr: false,
      watch: null,
      cors: false,
      fs: { strict: true, allow: ['/work', '/opt/web/node_modules'] },
    },
    plugins: [
      {
        name: 'gaia-api',
        configureServer(instance) {
          instance.middlewares.use((req, res, next) => {
            if (!routes.includes(req.url)) {
              if (!req.url.startsWith('/api/')) return next();
              res.writeHead(403);
              return res.end();
            }
            if (req.method !== 'GET') {
              res.writeHead(405);
              return res.end();
            }
            readService(req.url).then(
              (json) => {
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(json);
              },
              () => {
                res.writeHead(502);
                res.end();
              },
            );
          });
        },
      },
    ],
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const url = new URL(config.route ?? '/' + basename(entry), origin);
  if (url.origin !== origin) throw Error('Expected a local application route');
  const maps = new Map();

  async function load(file) {
    if (!maps.has(file)) {
      const result = await server.transformRequest(location(root, file));
      const raw = result?.map;
      maps.set(file, raw?.mappings ? new SourceMapConsumer(raw) : null);
    }
    return maps.get(file);
  }

  async function point(file, line) {
    const target = location(root, file);
    const urlRegex = '^' + escaped(new URL(target, origin).href) + '(?:\\?.*)?$';
    if (file === entry) return { line, column: 0, urlRegex: '^' + escaped(url.href) + '$' };
    const map = await load(file);
    if (!map) return { line, column: 0, urlRegex };
    const pos = map.generatedPositionFor({
      source: map.sources[0],
      line,
      column: 0,
      bias: SourceMapConsumer.LEAST_UPPER_BOUND,
    });
    if (pos.line == null || map.originalPositionFor(pos).line !== line) return;
    return { ...pos, urlRegex };
  }

  async function frame(frame, id, href) {
    const { lineNumber, columnNumber } = frame.location;
    const script = new URL(href || url.href, origin);
    const pathname = decodeURIComponent(script.pathname);
    const absolute = pathname.startsWith('/@fs/')
      ? resolve(pathname.slice(5))
      : resolve(root, '.' + pathname);
    const path =
      script.href === url.href
        ? entry
        : absolute.startsWith('/work/') && script.origin === origin
          ? relative('/work', absolute)
          : '(dependency)';
    const pos =
      /\.[cm]?[jt]sx?$/.test(path) && !path.includes('node_modules/')
        ? (await load(path).catch(() => null))?.originalPositionFor({
            line: lineNumber + 1,
            column: columnNumber,
          })
        : null;
    return {
      id,
      name: frame.functionName || '(anonymous)',
      source: { path: '/work/' + path },
      line: pos?.line ?? lineNumber + 1,
      column: (pos?.column ?? columnNumber) + 1,
    };
  }

  return { server, origin, url: url.href, frame, point };
}

module.exports = { start };
