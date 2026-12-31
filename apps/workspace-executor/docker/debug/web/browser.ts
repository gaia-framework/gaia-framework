// This adapter runs inside the network-disabled browser guest.
// Only the in-guest development server listens on loopback. Chromium uses a private pipe.
import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Protocol } from 'devtools-protocol/types/protocol.js';
import { build } from 'esbuild';
import { SourceMapConsumer } from 'source-map-js';
import type { ViteDevServer } from 'vite';
import { chromium } from './browser/chromium.js';
import { interact, capture } from './browser/input.js';
import { start } from './browser/project.js';
import { ScriptRegistry, PauseReferences } from './browser/references.js';
import type {
  AdapterRequest,
  BrowserEvent,
  Launch,
  Remote,
  ServiceReply,
  SetPoints,
  Viewport,
} from './browser/protocol.js';

let seq = 0;

function send(message: object) {
  const json = JSON.stringify({ seq: ++seq, ...message });
  process.stdout.write('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json);
}

const servicesInFlight = new Map<number, (reply: ServiceReply) => void>();

function readService(route: string): Promise<string> {
  if (servicesInFlight.size >= 4) return Promise.reject(new Error('Too many active requests'));
  return new Promise((resolve, reject) => {
    const id = seq + 1;
    const timer = setTimeout(() => {
      servicesInFlight.delete(id);
      reject(new Error('Service timed out'));
    }, 5000);
    servicesInFlight.set(id, (reply) => {
      clearTimeout(timer);
      if (reply.success) resolve(reply.body.json);
      else reject(new Error('Service unavailable'));
    });
    send({ type: 'request', command: 'readService', arguments: { route } });
  });
}

function event(event: string, body: object = {}) {
  send({ type: 'event', event, body });
}

let child: ChildProcess | undefined;
let server: ReturnType<typeof createServer> | ViteDevServer | undefined;
let remote: Remote;
let map: SourceMapConsumer | undefined;
let origin: string;
let project: Awaited<ReturnType<typeof start>> | undefined;
let viewport: Viewport | undefined;
let mainFrame: string | undefined;
let navigating = false;
let frames: Protocol.Debugger.CallFrame[] = [];
let exception = '';
let entry: string;
let references = new PauseReferences();
const scripts = new ScriptRegistry();
const breaks = new Map<string, string[]>();
const byId = new Map<string, { line: number; source: { path: string }; verified: boolean }>();

async function devServer(path: string) {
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
  const js = result.outputFiles.find((f) => f.path.endsWith('.js'))?.contents;
  const sourceMap = result.outputFiles.find((f) => f.path.endsWith('.js.map'));
  if (!js || !sourceMap) throw new Error('Missing application output');
  map = new SourceMapConsumer(JSON.parse(sourceMap.text));
  const http = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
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
      if (!file.startsWith('/work/')) throw new Error('Expected a workspace file');
      if (file.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript');
      if (file.endsWith('.css')) res.setHeader('Content-Type', 'text/css');
      res.end(await readFile(file));
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  server = http;
  await new Promise<void>((ok, fail) => {
    http.once('error', fail);
    http.listen(0, '127.0.0.1', ok);
  });
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Missing application address');
  origin = 'http://127.0.0.1:' + address.port;
}

async function resize({ width = 1280, height = 720 }) {
  if (viewport?.width === width && viewport?.height === height) return;
  if (![width, height].every((n) => Number.isInteger(n) && n >= 160 && n <= 4096) || width * height > 8388608)
    throw new Error('Invalid viewport');
  await remote('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  viewport = { width, height };
}

function receive(message: BrowserEvent) {
  const { method, params } = message;
  if (method === 'Debugger.scriptParsed' || method === 'Runtime.executionContextDestroyed') {
    scripts.receive(method, params);
  } else if (method === 'Runtime.executionContextsCleared') {
    scripts.receive(method, {});
  }
  if (
    (method === 'Page.frameStartedLoading' || method === 'Page.frameStoppedLoading') &&
    params.frameId === mainFrame
  ) {
    if (method === 'Page.frameStartedLoading') navigating = true;
    if (method === 'Page.frameStoppedLoading') navigating = false;
  }
  if (method === 'Fetch.requestPaused') {
    const local = URL.canParse(params.request.url) && new URL(params.request.url).origin === origin;
    const requestId = params.requestId;
    const decision = local
      ? remote('Fetch.continueRequest', { requestId })
      : remote('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
    void decision.catch(() => {});
    return;
  }
  if (method === 'Page.javascriptDialogOpening') {
    void remote('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
    event('output', { category: 'console', output: 'Browser dialog dismissed in the isolated preview.\n' });
    return;
  }
  receiveDebugEvent(message);
}

function receiveDebugEvent({ method, params }: BrowserEvent) {
  if (method === 'Debugger.breakpointResolved') {
    const breakpoint = byId.get(params.breakpointId);
    if (breakpoint && !breakpoint.verified) {
      breakpoint.verified = true;
      event('breakpoint', { reason: 'changed', breakpoint });
    }
  } else if (method === 'Debugger.paused') {
    frames = params.callFrames.slice(0, 32);
    references = new PauseReferences();
    exception = params.data?.description ?? '';
    const reason = params.hitBreakpoints?.length ? 'breakpoint' : 'step';
    event('stopped', { reason: params.reason === 'exception' ? 'exception' : reason, threadId: 1 });
  } else if (method === 'Debugger.resumed') {
    frames = [];
    references = new PauseReferences();
    exception = '';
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

async function launch({ path, services, width, height }: Launch) {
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
    project = await start(path, readService, services);
    origin = project.origin;
    server = project.server;
  } else await devServer(path);
  await remote('Runtime.enable');
  await remote('Page.enable');
  mainFrame = (await remote('Page.getFrameTree')).frameTree.frame.id;
  await remote('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] });
  // Set the initial viewport before navigation so first-render media queries are correct.
  await resize({ width, height });
  await remote('Debugger.enable');
  event('initialized');
}

async function frameInfo(frame: Protocol.Debugger.CallFrame, id: number) {
  const { lineNumber, columnNumber = 0, scriptId } = frame.location;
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

function generatedPoint(file: string, line: number) {
  if (!map) return { line, column: 0 };
  return map.generatedPositionFor({
    source: file,
    line,
    column: 0,
    bias: SourceMapConsumer.LEAST_UPPER_BOUND,
  });
}

async function setPoints(args: SetPoints) {
  const file = relative('/work', args.source.path);
  for (const breakpointId of breaks.get(file) ?? []) {
    byId.delete(breakpointId);
    await remote('Debugger.removeBreakpoint', { breakpointId });
  }
  const ids: string[] = [];
  if (args.breakpoints.length) breaks.set(file, ids);
  else breaks.delete(file);
  const breakpoints = [];
  for (const { line, condition } of args.breakpoints) {
    const pos = project ? await project.point(file, line) : generatedPoint(file, line);
    if (!pos?.line || (map && map.originalPositionFor(pos).line !== line)) {
      breakpoints.push({ verified: false, line });
      continue;
    }
    const target =
      'urlRegex' in pos && typeof pos.urlRegex === 'string'
        ? { urlRegex: pos.urlRegex }
        : { url: origin + '/app.js' };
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

// A click target must be visible and reachable at the point we report.
// Labels are page data. Never copy values from inputs or editable fields.
async function visibleControls() {
  const result = await remote('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const controls = [];
      for (const node of document.querySelectorAll('button,a[href],input,textarea,select,[role=button]')) {
        const r = node.getBoundingClientRect();
        const x = Math.floor(r.left + r.width / 2);
        const y = Math.floor(r.top + r.height / 2);
        if (!r.width || !r.height || !node.contains(document.elementFromPoint(x, y))) continue;
        const label = node.getAttribute('aria-label') || node.labels?.[0]?.innerText || node.innerText || node.placeholder || '';
        controls.push({ role: node.tagName.toLowerCase(), name: label.slice(0, 100), x, y });
        if (controls.length === 48) break;
      }
      return controls;
    })()`,
  });
  return result.result?.value;
}

const debuggerCommands = {
  continue: 'Debugger.resume',
  stepIn: 'Debugger.stepInto',
  next: 'Debugger.stepOver',
  stepOut: 'Debugger.stepOut',
  pause: 'Debugger.pause',
} as const;

async function handle(request: AdapterRequest) {
  const { command: cmd, arguments: a } = request;
  switch (cmd) {
    case 'initialize':
      return {
        supportsConfigurationDoneRequest: true,
        supportsBrowserInput: true,
        supportsBrowserViewport: true,
        exceptionBreakpointFilters: [{ filter: 'all', label: 'All exceptions' }],
      };
    case 'launch':
      await launch(a);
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
      return { stackFrames: await Promise.all(frames.map((frame, index) => frameInfo(frame, index))) };
    case 'scopes':
      return {
        scopes: frames[a.frameId].scopeChain.map((scope) => ({
          name: scope.type === 'local' ? 'Local' : scope.type,
          variablesReference: references.reference(scope.object.objectId),
        })),
      };
    case 'variables':
      return { variables: await references.variables(a.variablesReference, remote) };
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
      await remote(debuggerCommands[cmd]);
      break;
    case 'browserInput':
      if (a.operation === 'resize') await resize(a);
      else await interact(remote, origin, a);
      await delay(85);
      break;
    case 'capture': {
      // Link clicks and history changes can return before the next document
      // commits. Let the main frame settle without waiting for network idle.
      const deadline = Date.now() + 1500;
      while (navigating && !frames.length && Date.now() < deadline) await delay(30);
      return {
        ...viewport,
        jpeg: await capture(remote, viewport),
        elements: frames.length ? undefined : await visibleControls().catch(() => undefined),
        page: frames.length
          ? undefined
          : (
              await remote('Runtime.evaluate', {
                expression: 'document.body?.innerText?.slice(0,512) ?? ""',
                returnByValue: true,
              }).catch(() => undefined)
            )?.result?.value,
      };
    }
    case 'click':
      for (const type of ['mousePressed', 'mouseReleased'] as const)
        await remote('Input.dispatchMouseEvent', { type, x: a.x, y: a.y, button: 'left', clickCount: 1 });
      await delay(85);
      break;
    case 'disconnect':
      setTimeout(shutdown, 100);
      break;
    default:
      throw new Error('Unsupported request');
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
    const body = buffer.toString('utf8', split + 4, split + 4 + length);
    const msg: AdapterRequest | ServiceReply = JSON.parse(body);
    buffer = buffer.length === split + 4 + length ? Buffer.alloc(0) : buffer.subarray(split + 4 + length);
    if (msg.type === 'response') {
      servicesInFlight.get(msg.request_seq)?.(msg);
      servicesInFlight.delete(msg.request_seq);
      continue;
    }
    const response = { type: 'response', command: msg.command, request_seq: msg.seq };
    handle(msg).then(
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
