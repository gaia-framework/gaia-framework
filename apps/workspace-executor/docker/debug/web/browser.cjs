// This adapter runs inside the network-disabled browser guest.
// Only the in-guest development server listens on loopback. Chromium uses a private pipe.
const { build } = require('esbuild');
const { SourceMapConsumer } = require('source-map-js');
const { chromium } = require('./chromium.cjs');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { resolve, relative } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

let seq = 0;
function send(message) {
  const json = JSON.stringify({ seq: ++seq, ...message });
  process.stdout.write('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json);
}
const servicesInFlight = new Map();
function readService(route) {
  if (servicesInFlight.size >= 4) return Promise.reject(Error('Too many active requests'));
  return new Promise((resolve, reject) => {
    const id = seq + 1;
    const timer = setTimeout(() => {
      servicesInFlight.delete(id);
      reject(Error('Service timed out'));
    }, 5000);
    servicesInFlight.set(id, (reply) => {
      clearTimeout(timer);
      if (reply.success) resolve(reply.body.json);
      else reject(Error('Service unavailable'));
    });
    send({ type: 'request', command: 'readService', arguments: { route } });
  });
}

function event(event, body = {}) {
  send({ type: 'event', event, body });
}

let child, server, remote, map, origin, project;
let frames = [],
  exception = '',
  entry;
const objects = [],
  breaks = new Map(),
  byId = new Map(),
  scripts = new Map();

async function devServer(path) {
  const wrapper = path.endsWith('.tsx') || path.endsWith('.jsx');
  const content = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';
  const result = await build({
    stdin: {
      contents: wrapper
        ? 'import React from "react";import {createRoot} from "react-dom/client";import * as app from ' +
          JSON.stringify('./' + path) +
          ';if(app.default) createRoot(document.getElementById("root")).render(React.createElement(app.default));'
        : 'import ' + JSON.stringify('./' + path),
      resolveDir: '/work',
    },
    nodePaths: ['/opt/web/node_modules'],
    jsx: 'automatic',
    sourcemap: 'external',
    outfile: '/work/app.js',
    write: false,
    bundle: true,
    logLevel: 'silent',
  });
  const css = result.outputFiles.find((f) => f.path.endsWith('.css'))?.contents;
  const js = result.outputFiles.find((f) => f.path.endsWith('.js')).contents;
  map = new SourceMapConsumer(JSON.parse(result.outputFiles.find((f) => f.path.endsWith('.js.map')).text));
  server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/') {
        res.setHeader('Content-Type', 'text/html');
        return res.end(
          css ? content.replace('<body>', '<link rel="stylesheet" href="/app.css"><body>') : content,
        );
      }
      if (css && url.pathname === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        return res.end(css);
      }
      if (js && url.pathname === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        return res.end(js);
      }
      const file = resolve('/work', '.' + decodeURIComponent(url.pathname));
      if (!file.startsWith('/work/')) throw Error();
      if (file.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript');
      if (file.endsWith('.css')) res.setHeader('Content-Type', 'text/css');
      res.end(await readFile(file));
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  origin = 'http://127.0.0.1:' + server.address().port;
}

async function launch(path, services) {
  entry = path;
  ({ child, remote } = await chromium(receive, () => {
    event('output', {
      category: 'stderr',
      output: 'Browser closed. Verify the Chromium user namespace policy on the debugger host.\n',
    });
    process.exit(1);
  }));
  event('output', { category: 'console', output: 'Chromium sandbox verified (PID, network, seccomp).\n' });
  if (path.endsWith('.html')) {
    project = await require('./project.cjs').start(path, services, readService);
    origin = project.origin;
    server = project.server;
  } else await devServer(path);
  function receive({ method, params }) {
    if (method === 'Debugger.scriptParsed') scripts.set(params.scriptId, params.url);
    else if (method === 'Debugger.breakpointResolved') {
      const breakpoint = byId.get(params.breakpointId);
      if (breakpoint && !breakpoint.verified) {
        breakpoint.verified = true;
        event('breakpoint', { reason: 'changed', breakpoint });
      }
    } else if (method === 'Debugger.paused') {
      frames = params.callFrames.slice(0, 32);
      objects.length = 0;
      exception = params.data?.description ?? '';
      event('stopped', {
        reason:
          params.reason === 'exception' ? 'exception' : params.hitBreakpoints?.length ? 'breakpoint' : 'step',
        threadId: 1,
      });
    } else if (method === 'Debugger.resumed') {
      frames = [];
      event('continued', { threadId: 1 });
    } else if (method === 'Runtime.exceptionThrown')
      event('output', {
        category: 'stderr',
        output: params.exceptionDetails.exception?.description || params.exceptionDetails.text,
      });
    else if (method === 'Runtime.consoleAPICalled')
      event('output', {
        category: 'stdout',
        output: params.args.map((v) => v.value ?? v.description).join(' ') + '\n',
      });
  }
  await remote('Runtime.enable');
  await remote('Page.enable');
  await remote('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await remote('Debugger.enable');
  event('initialized');
}

function frameInfo(frame, id) {
  const { lineNumber, columnNumber, scriptId } = frame.location;
  const url = scripts.get(scriptId);
  if (project) return project.frame(frame, id, url);
  const pos =
    map && url === origin + '/app.js'
      ? map.originalPositionFor({ line: lineNumber + 1, column: columnNumber })
      : null;
  const source = pos?.source ?? (url === origin + '/' ? entry : url?.slice(origin.length + 1));
  return {
    id,
    name: frame.functionName || '(anonymous)',
    source: { path: resolve('/work', source || entry) },
    line: pos?.line ?? lineNumber + 1,
    column: (pos?.column ?? columnNumber) + 1,
  };
}

async function setPoints(args) {
  const file = relative('/work', args.source.path);
  for (const breakpointId of breaks.get(file) ?? []) {
    byId.delete(breakpointId);
    await remote('Debugger.removeBreakpoint', { breakpointId });
  }
  const ids = [];
  breaks.set(file, ids);
  const breakpoints = [];
  for (const { line, condition } of args.breakpoints) {
    const pos = project
      ? await project.point(file, line)
      : map
        ? map.generatedPositionFor({
            source: file,
            line,
            column: 0,
            bias: SourceMapConsumer.LEAST_UPPER_BOUND,
          })
        : { line, column: 0 };
    if (!pos?.line || (map && map.originalPositionFor(pos).line !== line)) {
      breakpoints.push({ verified: false, line });
      continue;
    }
    const target = project ? { urlRegex: pos.urlRegex } : { url: origin + '/app.js' };
    const { breakpointId, locations } = await remote('Debugger.setBreakpointByUrl', {
      ...target,
      lineNumber: pos.line - 1,
      columnNumber: pos.column,
      condition,
    });
    ids.push(breakpointId);
    // A URL match registered before navigation is pending until Chromium
    // resolves it to a script and sends a breakpointResolved event.
    const point = { line, source: args.source, verified: locations.length > 0 };
    byId.set(breakpointId, point);
    breakpoints.push(point);
  }
  return { breakpoints };
}

async function handle(cmd, a) {
  switch (cmd) {
    case 'initialize':
      return {
        supportsConfigurationDoneRequest: true,
        exceptionBreakpointFilters: [{ filter: 'all', label: 'All exceptions' }],
      };
    case 'launch':
      await launch(a.path, a.services);
      break;
    case 'configurationDone':
      await remote('Page.navigate', { url: project?.url ?? origin + '/' });
      event('thread', { reason: 'started', threadId: 1 });
      break;
    case 'setBreakpoints':
      return setPoints(a);
    case 'threads':
      return { threads: [{ id: 1, name: 'Page' }] };
    case 'stackTrace':
      return { stackFrames: await Promise.all(frames.map(frameInfo)) };
    case 'scopes':
      return {
        scopes: frames[a.frameId].scopeChain.map((scope) => ({
          name: scope.type === 'local' ? 'Local' : scope.type,
          variablesReference: objects.push(scope.object.objectId),
        })),
      };
    case 'variables': {
      const { result } = await remote('Runtime.getProperties', {
        objectId: objects[a.variablesReference - 1],
        ownProperties: true,
        generatePreview: false,
      });
      return {
        variables: result.slice(0, 64).map((p) => ({
          name: p.name,
          value:
            p.value?.type === 'function'
              ? '[Function]'
              : String(p.value?.value ?? p.value?.description ?? p.value?.type ?? '(accessor)').slice(0, 512),
          variablesReference: p.value?.objectId ? objects.push(p.value.objectId) : 0,
        })),
      };
    }
    case 'setExceptionBreakpoints':
      await remote('Debugger.setPauseOnExceptions', { state: a.filters.length ? 'all' : 'none' });
      break;
    case 'exceptionInfo':
      return { description: exception };
    case 'continue':
    case 'stepIn':
    case 'next':
    case 'stepOut':
    case 'pause':
      await remote('Debugger.' + ({ continue: 'resume', stepIn: 'stepInto', next: 'stepOver' }[cmd] ?? cmd));
      break;
    case 'capture':
      return {
        jpeg: (await remote('Page.captureScreenshot', { format: 'jpeg', quality: 75 })).data,
        page: frames.length
          ? undefined
          : (
              await remote('Runtime.evaluate', {
                expression: 'document.body.innerText.slice(0,512)',
                returnByValue: true,
              })
            ).result.value,
      };
    case 'click':
      for (const type of ['mousePressed', 'mouseReleased'])
        await remote('Input.dispatchMouseEvent', { type, x: a.x, y: a.y, button: 'left', clickCount: 1 });
      await delay(200);
      break;
    case 'disconnect':
      setTimeout(shutdown, 100);
      break;
    default:
      throw Error('Unsupported request');
  }
  return {};
}

function shutdown() {
  child?.kill();
  server?.close();
  process.exit();
}
process.stdin.on('end', shutdown);
let buffer = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const split = buffer.indexOf('\r\n\r\n');
    if (split < 0) return;
    const length = Number(buffer.toString('ascii', 0, split).split(':')[1]);
    if (buffer.length < split + 4 + length) return;
    const msg = JSON.parse(buffer.toString('utf8', split + 4, split + 4 + length));
    buffer = buffer.subarray(split + 4 + length);
    if (msg.type === 'response') {
      servicesInFlight.get(msg.request_seq)?.(msg);
      servicesInFlight.delete(msg.request_seq);
      continue;
    }
    const response = { type: 'response', command: msg.command, request_seq: msg.seq };
    handle(msg.command, msg.arguments ?? {}).then(
      (body) => send({ ...response, success: true, body }),
      () => {
        if (msg.command === 'launch')
          event('output', {
            category: 'stderr',
            output: 'Check the Chromium sandbox, project entry and preinstalled dependencies.\n',
          });
        send({ ...response, success: false });
      },
    );
  }
});
