import { readBrowserFrame } from './browser/BrowserFrame.js';
import { BrowserServices, type ServiceScope } from './browser/BrowserServices.js';
import { browserInput, browserPoint, browserViewport, defaultViewport } from './browser/BrowserInput.js';
import { randomInt } from 'node:crypto';
import { allowedPath, docker, field, requireCode } from './Guard.js';
import { AdapterDeclined, DapChannel, type Packet } from './adapters/DapChannel.js';
import { buildArgs, configuration, launchSettings } from './adapters/DebugAdapters.js';

const list = (value: unknown) => (Array.isArray(value) ? value.slice(0, 64) : []);
const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 512) : '');
const identifier = /^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*){0,5}$/;

function validCondition(condition: string) {
  const comparison = /^[a-zA-Z_$][\w$]* *(?:==|!=|[<>]=?) *(\S.*)$/.exec(condition);
  if (!comparison) return false;
  const value = comparison[1];
  return /^-?\d+(?:\.\d+)?$/.test(value) ||
    /^(?:true|false|True|False|"[\w .-]*")$/.test(value);
}

function points(path: string, lines: unknown = [], conditions: unknown = []) {
  requireCode(
    allowedPath(path) &&
      Array.isArray(lines) &&
      lines.length <= 64 &&
      new Set(lines).size === lines.length &&
      Array.isArray(conditions) &&
      (!conditions.length || conditions.length === lines.length),
  );
  return lines.map((line, i) => {
    const condition = conditions[i] ?? '';
    requireCode(
      Number.isSafeInteger(line) &&
        line > 0 &&
        line <= 1_000_000 &&
        typeof condition === 'string' &&
        condition.length <= 120 &&
        (!condition || validCondition(condition)),
      'Invalid breakpoint',
      422,
    );
    return { path, line: line as number, condition: condition || undefined };
  });
}

type Variable = { name: string; value: string; reference?: number };
type Snapshot = {
  state: 'starting' | 'paused' | 'running' | 'error' | 'ended';
  path: string;
  runtime: string;
  line?: number;
  reason?: string;
  output: string;
  breakpoints: number[];
  points: ReturnType<typeof points>;
  frames: { id: number; name: string; line: number; path: string }[];
  variables: Variable[];
  expanded: Variable[];
  watches: Variable[];
  threads: { id: number; name: string }[];
  threadId?: number;
  frameId?: number;
  exception?: string;
  breakOnExceptions?: boolean;
  screenshot?: string;
  browserInput?: boolean;
  viewportWidth?: number;
  viewportHeight?: number;
  page?: string;
  elements?: { role: string; name: string; x: number; y: number }[];
};

type LaunchContext = {
  ended?: () => void;
  previous?: Debugger;
  revision?: string;
  scope?: ServiceScope;
};

export class Debugger {
  readonly snapshot: Snapshot;
  private readonly finished = new Set<DapChannel>();
  private readonly channels: DapChannel[] = [];
  private active?: DapChannel;
  private thread?: number;
  private epoch = 0;
  private requested: ReturnType<typeof points>;
  private readonly watchNames = new Set<string>();
  private localsUnavailable = false;
  private warnedAboutLocals = false;
  private readonly variables = new Set<number>();
  private readonly browser?: BrowserServices;
  private viewport = defaultViewport;
  private resizable = false;
  private needsCapture = false;
  private readonly port: number;
  private busy = false;
  private filters: string[] = [];
  private readonly test: boolean;
  private assembly?: string;
  private ended?: () => void;

  // Return the starting snapshot immediately so callers can poll or cancel during a build.
  static start(container: string, input: Record<string, unknown>, context: LaunchContext = {}) {
    const session = new Debugger(container, input, context);
    void session.prepare().catch(() => session.fail());
    return session;
  }

  private constructor(
    private readonly container: string,
    input: Record<string, unknown>,
    { ended, previous, revision, scope }: LaunchContext,
  ) {
    const { runtime, path, mode } = launchSettings(input);
    this.ended = ended;
    if (runtime === 'browser') {
      if (previous?.resizable) this.viewport = previous.viewport;
      else if (input.width !== undefined || input.height !== undefined)
        this.viewport = browserViewport(input);
    }
    if (runtime === 'browser' && revision) this.browser = new BrowserServices(revision, path, scope);
    this.test = mode === 'test';
    this.requested =
      previous?.requested.slice() ??
      points(field(input.breakpointPath ?? path, 511), input.lines, input.conditions);
    if (previous) this.watchNames = new Set(previous.watchNames);
    this.port = ['node', 'typescript', 'go'].includes(runtime) ? randomInt(20000, 45000) : 0;
    this.snapshot = {
      path,
      runtime,
      breakOnExceptions: previous?.snapshot.breakOnExceptions,
      state: 'starting',
      output: '',
      breakpoints: [],
      points: [],
      frames: [],
      variables: [],
      threads: [],
      watches: [],
      expanded: [],
    };
  }

  private async prepare() {
    const { runtime, path } = this.snapshot;
    const build = buildArgs(runtime, path, this.test);
    if (build) {
      let result = await docker(['exec', '-e', 'HOME=/tmp', this.container, ...build]);
      if (runtime.startsWith('dotnet') && !path.endsWith('.dll')) {
        const marker = /\nGAIA_OUTPUT=([^/\\\r\n]+\.dll)$/.exec(result);
        requireCode(marker, 'Missing executable output', 422);
        this.assembly = marker[1];
        result = result.slice(0, marker.index);
      }
      // Keep the adapter's assembly name out of the console and separate build
      // diagnostics from the program's first line, even for a truncated build.
      const diagnostics = text(result).trimEnd();
      if (diagnostics) this.snapshot.output = diagnostics + '\n';
    }
    if (!this.done) await this.connect();
  }

  get done() {
    return ['ended', 'error'].includes(this.snapshot.state);
  }

  private clear() {
    this.epoch++;
    this.variables.clear();
    this.localsUnavailable = false;
    Object.assign(this.snapshot, {
      line: undefined,
      frameId: undefined,
      threadId: undefined,
      reason: undefined,
      frames: [],
      variables: [],
      expanded: [],
      threads: [],
      watches: [],
      exception: undefined,
    });
  }

  private fail() {
    if (this.done) return;
    this.close();
    this.snapshot.state = 'error';
    this.snapshot.reason =
      'Cannot start or inspect program. Check the entry file, build dependencies and debugger image.';
  }

  close() {
    if (this.done) return;
    this.clear();
    this.snapshot.state = 'ended';
    // Preserve restart settings and diagnostics, not a large frame on every
    // subsequent poll of a shared terminal.
    delete this.snapshot.screenshot;
    delete this.snapshot.page;
    delete this.snapshot.elements;
    this.browser?.close();
    this.active = undefined;
    for (const channel of this.channels.splice(0)) channel.close();
    this.finished.clear();
    const ended = this.ended;
    this.ended = undefined;
    ended?.();
  }

  private async connect(child?: Record<string, unknown>) {
    const { runtime, path } = this.snapshot;
    const channel = new DapChannel(
      this.container,
      this.port,
      !!child,
      (packet) => {
        if (!this.done) void this.receive(channel, packet).catch(() => this.fail());
      },
      () => {
        if (!this.finished.has(channel)) this.fail();
      },
      runtime,
    );
    this.channels.push(channel);
    const launch = {
      ...configuration(runtime, path, this.test, this.assembly),
      // LLDB's entry stop is the platform loader, before source-level breakpoints.
      ...((runtime === 'cpp' || runtime === 'rust') && this.requested.length ? { stopOnEntry: false } : {}),
      ...(this.browser ? { services: this.browser.routes } : {}),
    };
    const caps = await channel.request('initialize', {
      clientID: 'gaia',
      adapterID: launch.type,
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: 'path',
      supportsStartDebuggingRequest: true,
      supportsVariableType: true,
    });
    if (runtime === 'browser') {
      this.snapshot.browserInput = caps.supportsBrowserInput === true;
      this.resizable = this.snapshot.browserInput && caps.supportsBrowserViewport === true;
      if (this.resizable) {
        Object.assign(launch, this.viewport);
        this.snapshot.viewportWidth = this.viewport.width;
        this.snapshot.viewportHeight = this.viewport.height;
      } else this.viewport = defaultViewport;
    }
    this.filters = list(caps.exceptionBreakpointFilters)
      .map((f) => text(f.filter))
      .filter(Boolean);
    // Chromium creates a temporary profile and verifies its sandbox before Vite starts.
    await channel.request(
      child?.request === 'attach' ? 'attach' : 'launch',
      child || launch,
      runtime === 'browser' ? 45000 : undefined,
    );
  }

  private async configure(channel: DapChannel, path: string, next: ReturnType<typeof points>) {
    const remaining = this.requested.filter((p) => p.path !== path);
    requireCode(remaining.length + next.length <= 64);
    const result = await channel.request('setBreakpoints', {
      source: { path: '/work/' + path },
      breakpoints: next.map(({ line, condition }) => ({ line, condition })),
      lines: next.map((p) => p.line),
    });
    this.requested = [...remaining, ...next];
    this.snapshot.points = [
      ...this.snapshot.points.filter((p) => p.path !== path),
      ...list(result.breakpoints).flatMap((bp, i) =>
        bp.verified && next[i]
          ? [{ ...next[i], line: Number.isInteger(bp.line) ? bp.line : next[i].line }]
          : [],
      ),
    ];
    this.syncLines();
  }

  private syncLines() {
    this.snapshot.breakpoints = this.snapshot.points
      .filter((p) => p.path === this.snapshot.path)
      .map((p) => p.line)
      .sort((a, b) => a - b);
  }
  private async receive(channel: DapChannel, packet: Packet) {
    const body = packet.body || {};
    if (packet.type === 'request') {
      return this.respond(channel, packet);
    }
    if (packet.type !== 'event') return;
    switch (packet.event) {
      case 'initialized':
        await this.initializeChannel(channel);
        break;
      case 'output':
        if (
          ['console', 'stdout', 'stderr'].includes(String(body.category)) &&
          typeof body.output === 'string'
        )
          this.snapshot.output = (this.snapshot.output + body.output).slice(-16000);
        break;
      case 'breakpoint': {
        this.updateBreakpoint(body);
        break;
      }
      case 'thread':
        if (body.reason === 'started' && typeof body.threadId === 'number') this.thread = body.threadId;
        break;
      case 'stopped':
        if (typeof body.threadId === 'number') await this.inspect(channel, body.threadId, text(body.reason));
        break;
      case 'continued':
        this.clear();
        this.snapshot.state = 'running';
        break;
      case 'terminated':
        // js-debug forwards stdout over its parent session. Disconnect the child
        // first and wait for the parent to finish draining the launched process.
        if (this.channels.length > 1 && channel !== this.channels[0]) {
          this.finished.add(channel);
          await channel.request('disconnect', {}).catch(() => undefined);
          return;
        }
        this.close();
        break;
    }
  }

  private async respond(channel: DapChannel, packet: Packet) {
    if (packet.command === 'readService' && this.browser) {
      try {
        const result = await this.browser.read(packet.arguments?.route);
        channel.reply(packet, true, result);
      } catch {
        channel.reply(packet, false);
      }
      return;
    }
    const cfg = packet.arguments?.configuration as Record<string, unknown> | undefined;
    const child =
      ['node', 'typescript'].includes(this.snapshot.runtime) &&
      packet.command === 'startDebugging' &&
      this.channels.length === 1 &&
      typeof cfg?.__pendingTargetId === 'string';
    channel.reply(packet, child);
    if (child)
      await this.connect({
        type: 'pwa-node',
        name: 'Script',
        request: packet.arguments?.request,
        __pendingTargetId: cfg?.__pendingTargetId,
      });
  }

  private async initializeChannel(channel: DapChannel) {
    this.active = channel;
    for (const path of new Set(this.requested.map((point) => point.path))) {
      await this.configure(
        channel,
        path,
        this.requested.filter((point) => point.path === path),
      );
    }
    if (this.snapshot.breakOnExceptions && this.filters.length)
      await channel.request('setExceptionBreakpoints', { filters: this.filters });
    await channel.request('configurationDone');
    if (
      this.snapshot.state === 'starting' &&
      (!this.port || this.snapshot.runtime === 'go' || this.channels.length === 2)
    )
      this.snapshot.state = 'running';
  }

  private updateBreakpoint(body: Record<string, unknown>) {
    const bp = body.breakpoint as
      { line?: number; verified?: boolean; source?: { path?: string } } | undefined;
    const path = bp?.source?.path?.replace(/^\/work\//, '') || this.snapshot.path;
    const point = this.requested.find((p) => p.path === path && p.line === bp?.line);
    if (point) {
      const keep = this.snapshot.points.filter((p) => p.line !== point.line || p.path !== path);
      if (bp?.verified && body.reason !== 'removed') keep.push(point);
      this.snapshot.points = keep;
      this.syncLines();
    }
  }

  private async readLocals(channel: DapChannel, reference: number | undefined, epoch: number): Promise<Variable[]> {
    // Optimized .NET frames can have usable source and stack information
    // while the adapter rejects a locals request. Preserve the stopped frame.
    if (reference === undefined) return [];
    try {
      return await this.children(channel, reference, epoch);
    } catch (error) {
      if (epoch !== this.epoch) return [];
      if (this.snapshot.runtime !== 'dotnet-release' || !(error instanceof AdapterDeclined)) throw error;
      this.localsUnavailable = true;
      if (!this.warnedAboutLocals) {
        this.warnedAboutLocals = true;
        this.snapshot.output = (
          this.snapshot.output +
          '\nGAIA Code: Locals unavailable for this Release frame. Try a Debug build.\n'
        ).slice(-16000);
      }
      return [];
    }
  }

  private async inspect(channel: DapChannel, threadId: number, reason: string, frameId?: number) {
    // A fast stop can arrive before the response to Continue. Publish paused
    // only after the matching thread, frames, locals and watches are coherent.
    this.snapshot.state = 'starting';
    this.clear();
    this.active = channel;
    this.thread = threadId;
    const epoch = this.epoch;
    const stack = await channel
      .request('stackTrace', { threadId, startFrame: 0, levels: 32 })
      .catch((error) => {
        if (this.snapshot.runtime === 'go' && reason === 'entry') return { stackFrames: [] };
        throw error;
      });
    if (epoch !== this.epoch) return;
    const frames = list(stack.stackFrames).map((frame) => ({
      id: Number(frame.id),
      name: text(frame.name),
      path: text(frame.source?.path).replace(/^\/work\//, ''),
      line: Number.isInteger(frame.line) ? frame.line : 0,
    }));
    const top = frames.find((f) => f.id === frameId) ?? frames[0];
    const threads = list((await channel.request('threads')).threads).map((t) => ({
      id: Number(t.id),
      name: text(t.name),
    }));
    if (epoch !== this.epoch) return;
    const scopes = top ? list((await channel.request('scopes', { frameId: top.id })).scopes) : [];
    const local =
      scopes.find((scope) => scope.presentationHint === 'locals' || /^(local|arguments)/i.test(scope.name)) ??
      scopes[0];
    const variables = await this.readLocals(channel, local?.variablesReference, epoch);
    if (epoch !== this.epoch) return;
    let exception: string | undefined;
    if (reason === 'exception') {
      const info = await channel
        .request('exceptionInfo', { threadId })
        .catch(() => ({ description: 'Exception' }));
      exception = text(info.description) || 'Exception';
    }
    if (epoch !== this.epoch) return;
    Object.assign(this.snapshot, {
      frames,
      variables,
      threads,
      threadId,
      frameId: top?.id,
      line: top?.path === this.snapshot.path ? top.line : undefined,
      exception,
      reason,
    });
    await this.refreshWatches(channel, epoch);
    if (epoch === this.epoch) this.snapshot.state = 'paused';
  }

  private async children(channel: DapChannel, reference: number, epoch: number) {
    const result = await channel.request('variables', { variablesReference: reference, start: 0, count: 64 });
    if (epoch !== this.epoch) return [];
    return list(result.variables).map((v) => {
      const ref =
        Number.isSafeInteger(v.variablesReference) && v.variablesReference > 0
          ? v.variablesReference
          : undefined;
      if (ref) this.variables.add(ref);
      return { name: text(v.name), value: text(v.value), reference: ref };
    });
  }

  // Resolve watches through reported scopes. Never pass a client expression to evaluate.
  private async refreshWatches(channel: DapChannel, epoch: number) {
    const watches: Variable[] = [];
    for (const name of this.watchNames) {
      let group = this.snapshot.variables;
      let value: Variable | undefined;
      for (const [i, part] of name.split('.').entries()) {
        if (i) group = value?.reference ? await this.children(channel, value.reference, epoch) : [];
        value = group.find((v) => v.name === part);
      }
      if (epoch !== this.epoch) return;
      const missing = this.localsUnavailable ? 'Locals unavailable' : 'Out of scope';
      watches.push({ name, value: value?.value ?? missing, reference: value?.reference });
    }
    this.snapshot.watches = watches;
  }

  async act(input: Record<string, unknown>) {
    const action = field(input.action, 24);
    const channel = this.active;
    const state = this.snapshot;
    if (action === 'stop' && !channel) {
      this.close();
      return;
    }
    requireCode(channel && !this.done && !this.busy, 'Debugger unavailable', 409);
    const epoch = this.epoch;
    this.busy = true;
    try {
      if (action === 'stop') {
        await channel.request('disconnect', { terminateDebuggee: true }).catch(() => undefined);
        this.close();
      } else if (action === 'breakpoints') {
        const path = field(input.path ?? state.path, 511);
        await this.configure(channel, path, points(path, input.lines, input.conditions));
      } else if (action === 'exceptions') {
        requireCode(
          typeof input.enabled === 'boolean' && this.filters.length,
          'Exception filters unavailable',
          422,
        );
        await channel.request('setExceptionBreakpoints', { filters: input.enabled ? this.filters : [] });
        state.breakOnExceptions = input.enabled;
      } else if (action === 'capture' || action === 'click' || action === 'browserInput') {
        await this.browserAction(channel, action, input);
      } else if (['next', 'stepIn', 'stepOut', 'continue', 'pause'].includes(action)) {
        await this.step(channel, action, epoch);
      } else {
        await this.inspectAction(channel, action, input, epoch);
      }
    } finally {
      this.busy = false;
    }
  }

  private async browserAction(channel: DapChannel, action: string, input: Record<string, unknown>) {
    const state = this.snapshot;
    requireCode(state.runtime === 'browser');
    let gesture: { command: 'click' | 'browserInput'; args: object } | undefined;
    if (action !== 'capture') {
      requireCode(state.state === 'running', 'Resume the page before interacting.', 409);
      requireCode(!this.needsCapture, 'Refresh the browser view before sending more input.', 409);
      if (action === 'click') {
        gesture = { command: action, args: browserPoint(input, this.viewport) };
      } else {
        requireCode(state.browserInput, 'Update the Chromium guest to use browser input.', 422);
        if (input.operation === 'resize') {
          requireCode(this.resizable, 'Update the Chromium guest to resize the browser.', 422);
        }
        gesture = { command: 'browserInput', args: browserInput(input, this.viewport) };
      }
    }
    try {
      const frame = await readBrowserFrame(
        channel,
        () => !this.done && this.active === channel,
        this.resizable,
        gesture,
      );
      if (this.done || this.active !== channel) return;
      if (frame.viewport) {
        this.viewport = frame.viewport;
        state.viewportWidth = this.viewport.width;
        state.viewportHeight = this.viewport.height;
      }
      state.screenshot = frame.jpeg;
      state.page = frame.page;
      state.elements = frame.elements;
      this.needsCapture = false;
    } catch (error) {
      // A reconciling shell read must never present the previous page as
      // the current result, especially after a lost resize or submit.
      this.needsCapture = true;
      delete state.screenshot;
      delete state.page;
      delete state.elements;
      throw error;
    }
  }

  private async inspectAction(channel: DapChannel, action: string, input: Record<string, unknown>, epoch: number) {
    const state = this.snapshot;
    requireCode(state.state === 'paused' && this.thread !== undefined, 'Pause before inspecting', 409);
    if (action === 'thread') {
      const thread = state.threads.find((t) => t.id === input.threadId);
      requireCode(thread);
      await this.inspect(channel, thread.id, 'thread');
    } else if (action === 'frame') {
      const frame = state.frames.find((f) => f.id === input.frameId);
      requireCode(frame);
      await this.inspect(channel, this.thread, state.reason ?? 'frame', frame.id);
    } else if (action === 'watch') {
      const name = field(input.expression, 120);
      requireCode(identifier.test(name));
      if (!this.watchNames.delete(name)) {
        requireCode(this.watchNames.size < 8);
        this.watchNames.add(name);
      }
      await this.refreshWatches(channel, epoch);
    } else {
      const ref = input.reference;
      requireCode(action === 'expand' && typeof ref === 'number' && this.variables.has(ref));
      const children = await this.children(channel, ref, epoch);
      if (epoch === this.epoch) state.expanded = children;
    }
  }

  private async step(channel: DapChannel, action: string, epoch: number) {
    const state = this.snapshot;
    requireCode(
      action === 'pause' ? state.state === 'running' : state.state === 'paused',
      'Invalid debugger step',
      409,
    );
    await channel.request(action, { threadId: this.thread });
    if (action !== 'pause' && epoch === this.epoch) {
      this.clear();
      state.state = 'running';
    }
  }
}
