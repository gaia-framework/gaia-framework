import { hasDesktopPublisher, LiveKitDesktopPublishers } from '../isolated/supervisor/desktop/LiveKitDesktopPublishers.js';
import { DesktopVideoUplink } from '../isolated/supervisor/desktop/DesktopVideoUplink.js';
import WebSocket from 'ws';
import { randomBytes, randomInt } from 'node:crypto';
import { GUI_CONNECT_MS, GUI_MAX_FLOWS, guiHostname, guiObject, parseGuiFlowReply, parseGuiReady, type GuiFlowReply, type GuiReady } from '../isolated/protocol/GuiDeliveryFrames.js';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';

import { WheelJournalSigner } from './WheelJournalSigner.js';
import type { CommandJournal } from './CommandJournal.js';

export interface RunnerConnectionOptions {
  wheelJournal?: Pick<CommandJournal, 'committedWheelHash' | 'supportsGuiReceiptWait'>;
  websocketUrl: string;
  httpUrl: string;
  runId: string;
  token: string;
  generation?: number;
  refreshToken?: string;
  expiresAt?: string;
  environment: ActionEnvironment;
  execute: (request: ActionRequest) => Promise<ActionResponse>;
  onFatal?: () => void;
  gui?: boolean;
  videoSocket?: string;
  onGuiUnavailable?: () => void;
}

export class RunnerConnection {
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private renewalTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private attempts = 0;
  private renewing?: Promise<void>;
  private readonly cloneConnections = new WeakMap<ActionRequest, WebSocket>();

  captureCloneConnection(request: ActionRequest): () => void {
    const original = this.cloneConnections.get(request), credential = this.token;
    const check = () => {
      if (!original || this.stopped || this.socket !== original || original.readyState !== WebSocket.OPEN ||
        this.token !== credential || !Number.isFinite(this.expiresAt) || this.expiresAt <= Date.now()) throw new Error('Original clone connection closed');
    };
    check();
    return check;
  }

  private token: string;
  private expiresAt: number;
  private gui?: RunnerGuiAuthorization;
  private readonly guiSessions = new Set<RunnerGuiAuthorization>();

  constructor(private readonly options: RunnerConnectionOptions) {
    this.token = options.token;
    this.expiresAt = Date.parse(options.expiresAt ?? '');
  }

  start(): void {
    this.connect();
    this.scheduleRenewal();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.renewalTimer);
    this.gui?.seal();
    this.socket?.terminate();
  }

  authorizeGui(hostname: string): Promise<GuiEgressPermit> {
    if (!this.options.gui || this.stopped || !this.gui) return Promise.reject(new Error('GUI runner is unavailable'));
    return this.gui.authorize(hostname);
  }

  async drainGui(): Promise<void> { await Promise.all([...this.guiSessions].map(session => session.drain())); }

  private connect(): void {
    if (this.stopped) return;

    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` };

    if (this.options.generation !== undefined) {
      headers['X-Gaia-Workspace-Generation'] = String(this.options.generation);
      headers['X-Gaia-Workspace-Protocol'] = '2';
      headers['X-Gaia-Workspace-Capabilities'] = 'command_journal,async_exec,credential_renewal';
    }

    const nonce = this.options.gui ? randomBytes(32).toString('base64url') : undefined;
    const publishers = nonce && this.options.videoSocket && hasDesktopPublisher() ? new LiveKitDesktopPublishers() : undefined;
    const videos = new Map<string, DesktopVideoUplink>();
    if (nonce && this.options.videoSocket) {
      for (const fps of [12, 30, 60] as const) {
        for (const localCursor of [false, true]) {
          const suffix = (fps === 12 ? '' : '-' + fps) + (localCursor ? '-local' : '') + '.sock';
          const path = this.options.videoSocket.replace(/\.sock$/, suffix);
          videos.set(videoKey(fps, localCursor), new DesktopVideoUplink(path, fps, localCursor));
        }
      }
    }
    if (nonce) {
      headers['X-Gaia-Workspace-Capabilities'] += videos.size ? ',gui_delivery_v1,gui_video_v1,gui_video_30_v1,gui_video_60_v1,gui_video_local_cursor_v1' : ',gui_delivery_v1';
      if (publishers) headers['X-Gaia-Workspace-Capabilities'] += ',gui_video_livekit_v1';
      headers['X-Gaia-Gui-Nonce'] = nonce;
    }
    const socket = new WebSocket(this.options.websocketUrl, { headers, handshakeTimeout: 15_000 });
    const gui = nonce ? new RunnerGuiAuthorization(socket, nonce, this.options.runId, this.options.generation,
      this.expiresAt, () => { publishers?.seal(); for (const source of videos.values()) {
        source.stop();
      }
      this.options.onGuiUnavailable?.(); }) : undefined;
    if (gui) socket.once('upgrade', response => gui.setControlPeer(response.socket.remoteAddress));
    this.gui = gui;
    if (gui) {
      this.guiSessions.add(gui);
      void gui.drainAfterClose().then(() => this.guiSessions.delete(gui)).catch(() => undefined);
    }
    this.socket = socket;
    let awaitingPong = false;
    const heartbeat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (awaitingPong) {
        socket.terminate();
        return;
      }

      awaitingPong = true;
      socket.ping();
    }, 20_000);
    heartbeat.unref();
    socket.on('pong', () => { awaitingPong = false; });
    socket.on('open', () => {
      this.attempts = 0;
      console.log('Workspace runner connected');
    });
    socket.on('message', data => {
      void this.receive(socket, data.toString(), videos, publishers).catch(() => {
        // A persistence failure must never acknowledge an unrecorded result.
        console.error('Workspace command could not be durably recorded');
        socket.close(1011, 'Command persistence failure');
      });
    });
    socket.on('error', () => console.error('Workspace connection unavailable'));
    socket.on('unexpected-response', (_request, response) => {
      response.resume();
      socket.terminate();

      if ([401, 403, 409].includes(response.statusCode ?? 0) && this.options.refreshToken) {
        void this.renew().catch(() => this.scheduleRenewal(5_000));
      }
    });
    socket.on('close', () => {
      gui?.seal();
      clearInterval(heartbeat);
      // Intentional credential rotation has fresh credentials and a confirmed closed
      // predecessor. Unexpected disconnects still use randomized exponential backoff.
      if (!this.stopped && this.socket === socket && this.token !== headers.Authorization.slice(7)) this.connect();
      else this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer) return;

    const maximum = Math.min(30_000, 500 * 2 ** Math.min(this.attempts++, 6));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.connect();
    }, randomInt(maximum / 2, maximum));
  }

  private scheduleRenewal(delay?: number): void {
    if (this.stopped || !this.options.refreshToken) return;

    clearTimeout(this.renewalTimer);
    const remaining = this.expiresAt - Date.now();
    const renewalDelay = delay ?? Math.max(1_000, remaining - Math.min(60_000, remaining / 4));
    this.renewalTimer = setTimeout(() => {
      void this.renew().catch(() => this.scheduleRenewal(5_000));
    }, Math.min(2_147_483_647, Number.isFinite(renewalDelay) ? renewalDelay : 1_000));
  }

  private renew(): Promise<void> {
    this.renewing ??= this.fetchCredential().finally(() => { this.renewing = undefined; });

    return this.renewing;
  }

  private async fetchCredential(): Promise<void> {
    let baseEnd = this.options.httpUrl.length;

    while (baseEnd > 0 && this.options.httpUrl[baseEnd - 1] === '/') baseEnd--;

    const baseUrl = this.options.httpUrl.slice(0, baseEnd);
    const response = await fetch(
      `${baseUrl}/workspaces/runs/${encodeURIComponent(this.options.runId)}/credentials/renew`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.options.refreshToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ generation: this.options.generation }),
        signal: AbortSignal.timeout(15_000),
      },
    );

    if ([401, 403, 409, 410].includes(response.status)) {
      this.stop();
      this.options.onFatal?.();
      throw new Error('Workspace credential revoked');
    }

    if (!response.ok) throw new Error('Workspace credential renewal unavailable');

    const value = await response.json() as { runToken?: unknown; expiresAt?: unknown; generation?: unknown };

    if (typeof value.runToken !== 'string' || !value.runToken
      || typeof value.expiresAt !== 'string' || Date.parse(value.expiresAt) <= Date.now()
      || !Number.isFinite(Date.parse(value.expiresAt)) || value.generation !== this.options.generation) {
      throw new Error('Invalid workspace credential response');
    }

    if (this.stopped) return;

    this.token = value.runToken;
    this.options.environment.runToken = value.runToken;
    this.expiresAt = Date.parse(value.expiresAt);
    this.scheduleRenewal();
    this.gui?.seal();
    this.socket?.close(1000, 'Credential renewed');
  }

  private async receive(socket: WebSocket, raw: string, videos: ReadonlyMap<string, DesktopVideoUplink>, publishers?: LiveKitDesktopPublishers): Promise<void> {
    let request: unknown;

    try {
      request = JSON.parse(raw);
    } catch {
      this.send(socket, { error: 'Invalid JSON' });
      return;
    }

    if (this.options.gui) {
      const context = this.gui;
      if (!context || context.socket !== socket) throw new Error('Stale GUI runner socket');
      if (context.receive(request)) return;
      const ready = context.assertReady();
      if (publishers?.receive(request, ready, this.expiresAt)) return;
      if (videos.size && guiObject(request) && request.type === 'workspace.video.demand' && request.connectionId === ready.connectionId) {
        const fps = request.frameRate ?? 12;
        if (fps !== 12 && fps !== 30 && fps !== 60) return;
        const source = videos.get(videoKey(fps, request.localCursor === true));
        source?.demand(socket, () => context.assertReady());
        return;
      }
    }
    if (!isActionRequest(request)) {
      this.send(socket, { error: 'Invalid action request' });
      return;
    }

    if (['git_clone', 'git_fetch', 'git_push'].includes(request.action)) this.cloneConnections.set(request, socket);
    try {
      const response = await this.options.execute(request);
      const journal = this.options.wheelJournal;
      const gui = this.gui;
      const proof = journal?.supportsGuiReceiptWait && gui?.socket === socket && this.socket === socket
        && (request.action === 'gui_scroll' || request.action === 'command_status') && this.options.generation !== undefined
        ? gui.wheelJournalProof(this.options.runId, this.options.generation, request, response, journal)
        : undefined;
      this.send(socket, { ...response, runId: this.options.runId, ...(proof && { wheelJournal: proof }) });
    } finally { this.cloneConnections.delete(request); }
  }

  private send(socket: WebSocket, value: unknown): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
  }
}

function isActionRequest(value: unknown): value is ActionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const message = value as Record<string, unknown>;

  return typeof message.id === 'string' && message.id.trim().length > 0 && message.id.length <= 512
    && typeof message.action === 'string' && message.action.trim().length > 0;
}

/** A permit cannot outlive the exact original socket/credential that acknowledged it. */
export interface GuiEgressPermit { readonly expiresAt: number; readonly controlPeer: string; assertCurrent(): void }
interface GuiPending {
  readonly hostname: string;
  readonly resolve: (value: GuiFlowReply) => void;
  readonly reject: (error: Error) => void;
}

export class RunnerGuiAuthorization {
  private wheelSigner?: WheelJournalSigner;

  wheelJournalProof(workspaceId: string, generation: number, request: ActionRequest, response: ActionResponse,
    journal: Pick<CommandJournal, 'committedWheelHash'>) {
    const { connectionId } = this.assertReady();
    if (request.id !== response.id || request.action !== response.action) return undefined;
    this.wheelSigner ??= new WheelJournalSigner(workspaceId, generation, connectionId);
    return this.wheelSigner.proof(response, journal);
  }

  private ready?: GuiReady;
  private sealed = false;
  private sequence = 0;
  private peer?: string;
  private readonly created = performance.now();
  private readonly requests = new Map<string, GuiPending>();
  private readonly tasks = new Set<Promise<GuiEgressPermit>>();
  private readonly closed: Promise<void>;
  private readonly keeper = setInterval(() => { void this.socket; void this.tasks.size; void this.requests.size; }, 1000);
  private readonly readyTimer: ReturnType<typeof setTimeout>;

  constructor(readonly socket: WebSocket, private readonly nonce: string, private readonly workspaceId: string,
    private readonly generation: number | undefined, private readonly credentialExpiry: number,
    private readonly unavailable: () => void) {
    this.closed = new Promise<void>(resolve => socket.once('close', () => { this.seal(); resolve(); }));
    this.readyTimer = setTimeout(() => {
      if (!this.ready) { this.seal(); socket.close(1008, 'GUI ready deadline exceeded'); }
    }, GUI_CONNECT_MS);
    this.readyTimer.unref();
  }

  setControlPeer(address: string | undefined): void {
    if (this.peer || !address) { this.seal(); return; }
    this.peer = address.startsWith('::ffff:') ? address.slice(7) : address;
  }

  receive(value: unknown): boolean {
    if (!guiObject(value) || typeof value.type !== 'string' || !value.type.startsWith('workspace.gui.')) return false;
    if (value.type === 'workspace.gui.ready') {
      const ready = parseGuiReady(value);
      if (this.ready || this.sealed || performance.now() - this.created >= GUI_CONNECT_MS || ready.nonce !== this.nonce
        || ready.workspaceId !== this.workspaceId || ready.generation !== this.generation
        || !Number.isFinite(this.credentialExpiry) || Date.parse(ready.expiresAt) > this.credentialExpiry
        || Date.parse(ready.expiresAt) <= Date.now()) throw new Error('GUI ready binding differs');
      this.ready = Object.freeze(ready); clearTimeout(this.readyTimer);
      return true;
    }
    const reply = parseGuiFlowReply(value), pending = this.requests.get(reply.requestId), ready = this.ready;
    if (!pending || !ready || reply.nonce !== this.nonce || reply.connectionId !== ready.connectionId
      || reply.workspaceId !== this.workspaceId || reply.generation !== this.generation || reply.hostname !== pending.hostname
      || Date.parse(reply.expiresAt) > Date.parse(ready.expiresAt)) throw new Error('Unsolicited GUI authorization reply');
    // A reply can settle only this original pending promise, including after seal.
    pending.resolve(reply);

    return true;
  }

  assertReady(): GuiReady {
    if (this.sealed || !this.ready || !this.peer || this.socket.readyState !== WebSocket.OPEN
      || Date.now() >= Math.min(this.credentialExpiry, Date.parse(this.ready.expiresAt))) throw new Error('GUI runner is not authorized');
    return this.ready;
  }

  authorize(hostname: string): Promise<GuiEgressPermit> {
    const ready = this.assertReady();
    if (!guiHostname(hostname) || this.requests.size >= GUI_MAX_FLOWS || this.sequence >= Number.MAX_SAFE_INTEGER) {
      return Promise.reject(new Error('GUI authorization limit exceeded'));
    }
    const requestId = String(++this.sequence), started = performance.now();
    const reply = new Promise<GuiFlowReply>((resolve, reject) => {
      this.requests.set(requestId, { hostname, resolve, reject });
    });
    const timeout = setTimeout(() => {
      this.seal(); this.socket.close(1008, 'GUI authorization deadline exceeded');
    }, Math.min(GUI_CONNECT_MS, Math.max(1, Date.parse(ready.expiresAt) - Date.now())));
    timeout.unref();
    const frame = { type: 'workspace.gui.egress.authorize', version: 1, nonce: this.nonce,
      connectionId: ready.connectionId, requestId, workspaceId: this.workspaceId, generation: this.generation, hostname, port: 443 };
    const sent = new Promise<void>((resolve, reject) => {
      this.socket.send(JSON.stringify(frame), error => error ? reject(error) : resolve());
    });
    // Observe send failure immediately, retaining both original promises through settlement.
    void sent.catch(() => { this.seal(); this.socket.close(1011, 'GUI authorization send failed'); });
    const task = (async (): Promise<GuiEgressPermit> => {
      const [sendResult, replyResult] = await Promise.allSettled([sent, reply]);
      if (sendResult.status === 'rejected') throw sendResult.reason;
      if (replyResult.status === 'rejected') throw replyResult.reason;
      const answer = replyResult.value;
      this.assertReady();
      if (!answer.allowed || performance.now() - started >= GUI_CONNECT_MS || Date.parse(answer.expiresAt) <= Date.now()) {
        throw new Error('GUI authorization refused or expired');
      }
      const expiresAt = Math.min(this.credentialExpiry, Date.parse(ready.expiresAt), Date.parse(answer.expiresAt));
      return Object.freeze({ expiresAt, controlPeer: this.peer ?? '', assertCurrent: () => {
        if (this.assertReady() !== ready || Date.now() >= expiresAt) throw new Error('Original GUI permit is closed');
      } });
    })();
    this.tasks.add(task);
    void task.finally(() => { clearTimeout(timeout); this.requests.delete(requestId); this.tasks.delete(task); }).catch(() => undefined);

    return task;
  }

  seal(): void {
    if (this.sealed) return;
    this.sealed = true;
    clearTimeout(this.readyTimer);
    const error = new Error('Original GUI authority closed');
    for (const request of this.requests.values()) request.reject(error);
    this.unavailable();
  }

  async drain(): Promise<void> {
    this.seal();
    await this.closed;
    await Promise.allSettled(this.tasks);
    clearInterval(this.keeper);
  }

  async drainAfterClose(): Promise<void> {
    await this.closed;
    await this.drain();
  }
}

function videoKey(fps: number, localCursor: boolean): string {
  return String(fps) + (localCursor ? '-local' : '');
}
