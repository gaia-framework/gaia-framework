import WebSocket from 'ws';
import { isGoogleTurnComplete, type ClientEvent, type GoogleServerEnvelope, type ServerContentEvent, type SetupEvent } from './types.js';

const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const SETUP_TIMEOUT_MS = 10000;
const RECOVERY_TIMEOUT_MS = 20000;

interface OutgoingFrame {
  serialized: string;
  toolResponseIds?: string[];
}

interface SessionCallbacks {
  event: (event: GoogleServerEnvelope) => void;
  ready?: (socket: WebSocket, resumed: boolean) => void;
  reconnecting?: () => void;
  failed: (code: string) => void;
}

/** Owns one logical call; socket replacement never creates a new conversation. */
export class GoogleRealtimeSession {
  private socket?: WebSocket;
  private closed = false;
  private ready = false;
  private recovering = false;
  private initialized = false;
  private handle?: string;
  private checkpointSafe = false;
  private callerInputSinceResponse = false;
  private awaitingPostToolOutput = false;
  private responseInProgress = false;
  private completed = false;
  private readonly pendingToolCalls = new Set<string>();
  private readonly settledToolCalls = new Set<string>();
  private queued: OutgoingFrame[] = [];
  private queuedBytes = 0;
  private attempts = 0;
  private setupTimer?: ReturnType<typeof setTimeout>;
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  private resolveReady!: (socket: WebSocket) => void;
  private rejectReady!: (error: Error) => void;
  readonly opened: Promise<WebSocket>;

  constructor(
    private readonly setup: SetupEvent,
    private readonly connectSocket: () => WebSocket,
    private readonly callbacks: SessionCallbacks,
    private readonly waitsForIdle = false,
  ) {
    this.opened = new Promise((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
  }

  start(): void {
    try { this.connect(); } catch { this.fail('realtime_connection_error'); }
  }

  send(event: ClientEvent): void {
    if (this.closed) throw new Error('Google realtime session is closed');
    const serialized = JSON.stringify(event);
    if (Buffer.byteLength(serialized) > MAX_BUFFER_BYTES) { this.fail('realtime_input_limit'); return; }
    const frame: OutgoingFrame = {
      serialized,
      toolResponseIds: 'toolResponse' in event ? event.toolResponse.functionResponses.map(response => response.id) : undefined,
    };
    if ((this.recovering && !frame.toolResponseIds) || !this.ready) {
      this.queuedBytes += Buffer.byteLength(serialized);
      if (this.queuedBytes > MAX_BUFFER_BYTES) { this.fail('realtime_backpressure'); return; }
      this.queued.push(frame);
      return;
    }
    this.sendFrame(frame);
  }

  private sendFrame({ serialized, toolResponseIds }: OutgoingFrame): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) { this.fail('realtime_connection_lost'); return; }
    if (this.socket.bufferedAmount + Buffer.byteLength(serialized) > MAX_BUFFER_BYTES) { this.fail('realtime_backpressure'); return; }
    this.checkpointSafe = false;
    this.completed = false;
    this.socket.send(serialized);

    if (toolResponseIds) {
      this.awaitingPostToolOutput = true;
      for (const id of toolResponseIds) this.settleToolCall(id);
    } else {
      this.callerInputSinceResponse = true;
    }
  }

  private connect(): void {
    if (this.closed) return;
    const socket = this.connectSocket();
    this.socket = socket;
    this.ready = false;
    this.setupTimer = setTimeout(() => this.connectionLost(socket, 'realtime_setup_timeout'), SETUP_TIMEOUT_MS);
    socket.on('open', () => {
      if (this.socket !== socket || this.closed) return;
      const setup = this.handle
        ? { ...this.setup.setup, sessionResumption: { handle: this.handle } }
        : this.setup.setup;
      socket.send(JSON.stringify({ setup }));
    });
    socket.on('message', raw => {
      if (this.closed || socket !== this.socket) return;
      try { this.receive(JSON.parse(raw.toString()) as GoogleServerEnvelope); }
      catch { this.fail('realtime_invalid_provider_event'); }
    });
    socket.on('error', () => this.connectionLost(socket, 'realtime_connection_error'));
    socket.on('close', code => this.connectionLost(socket, code === 1007 || code === 1008 ? 'realtime_provider_rejected' : 'realtime_connection_lost'));
  }

  private receive(event: GoogleServerEnvelope): void {
    if (event.error) { this.fail('realtime_provider_error'); return; }
    if (event.setupComplete) this.onReady();
    if (this.setup.setup.sessionResumption) this.trackBoundary(event);
    this.callbacks.event(event);
    if (event.goAway && this.setup.setup.sessionResumption) this.beginRecovery();
    if (this.recovering && this.ready && this.checkpointSafe) this.replaceSocket();
  }

  private trackBoundary(event: GoogleServerEnvelope): void {
    this.trackToolCalls(event);
    if (event.serverContent) this.trackOutput(event.serverContent);

    const update = event.sessionResumptionUpdate;
    if (!update) return;
    // Developer API has no transparent/consumed-message checkpoint. Never replay
    // sent input; only reuse a completed-turn handle with no newer outgoing input.
    this.checkpointSafe = Boolean(update.resumable && update.newHandle && this.completed);
    if (this.checkpointSafe) this.handle = update.newHandle;
  }

  private trackToolCalls(event: GoogleServerEnvelope): void {
    for (const call of event.toolCall?.functionCalls ?? []) {
      if (this.settledToolCalls.has(call.id) || this.pendingToolCalls.has(call.id)) continue;

      this.pendingToolCalls.add(call.id);
      this.trackResponseStart();
    }

    for (const id of event.toolCallCancellation?.ids ?? []) this.settleToolCall(id);
  }

  private settleToolCall(id: string): void {
    this.pendingToolCalls.delete(id);
    this.settledToolCalls.add(id);
  }

  private trackResponseStart(): void {
    if (!this.responseInProgress) this.callerInputSinceResponse = false;
    this.responseInProgress = true;
    this.checkpointSafe = false;
    this.completed = false;
  }

  private trackOutput(content: ServerContentEvent['serverContent']): void {
    if (content.modelTurn || content.outputTranscription || content.interactionStatus === 'IN_PROGRESS') {
      this.trackResponseStart();
    }

    // Extended Thinking may speak again after a background tool result in the same
    // interaction. This accounts for the result only; overlapping caller input is still uncertain.
    if (content.modelTurn?.parts?.length || content.outputTranscription?.text) {
      this.awaitingPostToolOutput = false;
    }
    if (isGoogleTurnComplete(content, this.waitsForIdle)) {
      this.completed = this.responseInProgress && !this.callerInputSinceResponse && !this.awaitingPostToolOutput && this.pendingToolCalls.size === 0;
      this.responseInProgress = false;
    }
  }

  private onReady(): void {
    if (this.ready || !this.socket) return;
    clearTimeout(this.setupTimer);
    const resumed = this.initialized;
    this.initialized = true;
    this.ready = true;
    this.recovering = false;
    this.attempts = 0;
    clearTimeout(this.recoveryTimer);
    this.callbacks.ready?.(this.socket, resumed);
    this.resolveReady(this.socket);
    const queued = this.queued;
    this.queued = [];
    this.queuedBytes = 0;
    for (const frame of queued) {
      if (this.closed) break;
      this.sendFrame(frame);
    }
  }

  private beginRecovery(): void {
    if (this.recovering || this.closed) return;
    this.recovering = true;
    this.callbacks.reconnecting?.();
    this.recoveryTimer = setTimeout(() => this.fail('realtime_resumption_unconfirmed'), RECOVERY_TIMEOUT_MS);
    if (this.checkpointSafe) this.replaceSocket();
    else if (this.socket?.readyState === WebSocket.OPEN) {
      // Queue new microphone input while the old connection drains its final turn.
      this.socket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
  }

  private replaceSocket(): void {
    if (!this.handle || !this.checkpointSafe) { this.fail('realtime_resumption_unconfirmed'); return; }
    if (++this.attempts > 2) { this.fail('realtime_reconnect_failed'); return; }
    const previous = this.socket;
    this.socket = undefined;
    clearTimeout(this.setupTimer);
    previous?.terminate();
    this.start();
  }

  private connectionLost(socket: WebSocket, code: string): void {
    if (this.closed || socket !== this.socket) return;
    if (!this.setup.setup.sessionResumption || !this.initialized || code === 'realtime_provider_rejected') { this.fail(code); return; }
    if (!this.checkpointSafe) { this.fail('realtime_resumption_unconfirmed'); return; }
    if (this.recovering) this.replaceSocket();
    else this.beginRecovery();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.setupTimer);
    clearTimeout(this.recoveryTimer);
    this.queued = [];
    this.queuedBytes = 0;
    this.handle = undefined;
    this.socket?.terminate();
    if (!this.initialized) this.rejectReady(new Error('Google realtime session closed before setup'));
  }

  private fail(code: string): void {
    if (this.closed) return;
    this.close();
    this.callbacks.failed(code);
  }
}
