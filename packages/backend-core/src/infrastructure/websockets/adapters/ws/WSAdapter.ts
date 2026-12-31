import { DesktopVideoPublisher } from './DesktopVideoPublisher.js';
import { LiveKitDesktopDemand } from './LiveKitDesktopDemand.js';
import { DesktopInputServiceFactory, serveDesktopInput } from '../../../../modules/workspaces/infrastructure/api/desktop/DesktopInputSocket.js';
import type { WorkspaceGuiHumanService } from '../../../../modules/workspaces/application/services/gui/WorkspaceGuiHumanService.js';
import type { DesktopVideoTransport } from '../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';
import { WebSocketConnectionAuthorization } from '../../services/auth/WebSocketConnectionAuthorization.js';
import { assertWorkspaceSocketAuthorized } from '../../services/auth/assertWorkspaceSocketAuthorized.js';
import { WebSocketRenewalService } from '../../../../modules/auth/application/services/sessions/WebSocketRenewalService.js';
import AuthTypes from '../../../../modules/auth/infrastructure/di/types.js';
import { IncomingMessage, Server } from 'node:http';
import WebSocket, { RawData, WebSocketServer } from 'ws';
import { WebSocketAdapter } from '../WebSocketAdapter.js';
import { inject, injectable, optional } from 'inversify';
import { VoiceSessionAppService } from '../../../../core/application/services/voice/session/VoiceSessionAppService.js';
import type { SocketWrapper, WorkspaceWheelReplyPair } from '../../../../shared/types/SocketWrapper.js';
import { v4 as uuidv4 } from 'uuid';
import {
  WebSocketAuthService,
  type WebSocketAuthResult,
} from '../../services/auth/WebSocketAuthService.js';
import { RootTypes } from '../../../di/types.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { WebSocketMessage } from '../../types/types.js';
import { WorkspaceTypes } from '../../../../modules/workspaces/infrastructure/di/types.js';
import { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { type WorkspaceRun, workspaceRunnerGeneration } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { getWebSocketQueryParam, parseWebSocketRequestUrl } from './WebSocketRequestUrl.js';
import { isWebSocketBotPlatform } from '../../routing/WebSocketBotPlatformResolver.js';
import { LiveTranscriptionAppService } from '../../../../core/application/services/media/LiveTranscriptionAppService.js';
import { ConfigService } from '@gaia-framework/config';
import { observeLatency } from '../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { LiveMicrophoneIngress, type VoiceInputLimit } from './LiveMicrophoneIngress.js';
import { resolveConfiguredHttpOrigins } from '../../../../config/resolveConfiguredOrigins.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { WebSocketUpgradeEndpoint } from '../../../../shared/interfaces/WebSocketUpgradeEndpoint.js';


// Only the ordinary runner response envelope may enter a receipt lane. A typed
// envelope can invoke a different controller, even if it copies these IDs.
function runnerReply(message: WebSocketMessage, runId: string | undefined, id: string, action: string) {
  if (!message || typeof message !== 'object' || Buffer.isBuffer(message)
    || message.runId !== runId || message.id !== id || message.action !== action || message.success !== true
    || !Object.keys(message).every(key => ['id', 'action', 'success', 'payload', 'runId'].includes(key))) return;
  return message;
}

function wireBytes(message: RawData | string): number {
  if (typeof message === 'string') return Buffer.byteLength(message, 'utf8');
  if (Array.isArray(message)) return message.reduce((sum, buffer) => sum + buffer.byteLength, 0);
  return message.byteLength;
}

function publishDesktopFrame(message: RawData | string, publishers?: ReadonlyMap<number, DesktopVideoPublisher>): void {
  if (!publishers || !Buffer.isBuffer(message) || message.length > 262156) throw new Error('Unexpected desktop frame');
  const size = message.readUInt32LE(0);
  const publisher = publishers.get(size >>> 29);
  if (!publisher) throw new Error('Unexpected desktop frame rate');
  message.writeUInt32LE(size & 0x1fffffff, 0);
  publisher.frame(message);
}

function frameType(message: WebSocketMessage): string | undefined {
  if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string') return;
  return message.type;
}

function matchesWheelReceipt(message: WebSocketMessage, runId: string | undefined, pair: WorkspaceWheelReplyPair) {
  const state = runnerReply(message, runId, pair.readId, 'command_status')?.payload;
  if (!state || typeof state !== 'object' || !('status' in state) || state.status !== 'completed'
    || !('commandId' in state) || state.commandId !== pair.wheelId
    || !('requestHash' in state) || state.requestHash !== pair.requestHash || !('response' in state)) return false;
  const original = state.response;
  return !!original && typeof original === 'object' && 'id' in original && original.id === pair.wheelId
    && 'action' in original && original.action === 'gui_scroll' && 'success' in original && original.success === true;
}

/** Original authenticated runner socket, including its accepted verification/send promises. */
export class WorkspaceGuiSocketAuthorization {
  private sealed = false;
  private ready = false;
  private sequence = 0;
  private readonly pending = new Set<Promise<void>>();
  private observing?: Promise<void>;
  private readonly originalExpiry: number;
  private readonly closed: Promise<void>;
  private keeper?: ReturnType<typeof setInterval>;
  private readonly binding: Readonly<{ workspaceId: string; generation: number; parentRunId: string; userId: string }>;

  constructor(private readonly ws: WebSocket, private readonly service: Pick<WorkspaceRunAppService, 'verifyGuiRunnerCredential' | 'verifyGuiRunnerTransportCredential'>,
    private readonly token: string, private readonly nonce: string, private readonly connectionId: string,
    credential: { readonly run: WorkspaceRun; readonly expiresAt: string }, originalClosed?: Promise<void>) {
    const run = credential.run;
    this.closed = originalClosed ?? new Promise<void>(resolve => ws.once('close', () => resolve()));
    if (!service.verifyGuiRunnerCredential || !service.verifyGuiRunnerTransportCredential || !/^[A-Za-z0-9_-]{43}$/.test(nonce)
      || !run.durable || run.gui !== true || !['starting', 'running'].includes(run.status) || !run.parentRunId
      || !Number.isSafeInteger(run.generation) || Number(run.generation) < 1) throw new Error('GUI runner is unavailable');
    this.originalExpiry = Date.parse(credential.expiresAt);
    if (!Number.isFinite(this.originalExpiry) || this.originalExpiry <= Date.now()) throw new Error('GUI credential expired');
    this.binding = Object.freeze({ workspaceId: run.id, generation: Number(run.generation), parentRunId: run.parentRunId, userId: run.userId });
  }

  get videoBinding() { return this.binding; }

  start(registration: Promise<void>): Promise<void> {
    return this.track(async () => {
      await registration;
      await this.current(true);
      this.assertOpen();
      await this.send({ type: 'workspace.gui.ready', version: 1, nonce: this.nonce, connectionId: this.connectionId,
        ...this.binding, expiresAt: new Date(this.originalExpiry).toISOString() });
      this.assertOpen();
      this.ready = true;
    });
  }

  observe(): Promise<void> {
    // Coalesce only the actual in-flight observation, never cache successful authority.
    this.observing ??= this.track(async () => { await this.current(true); this.assertOpen(); })
      .finally(() => { this.observing = undefined; });
    return this.observing;
  }

  seal(): void { this.sealed = true; }

  assertCommandReady(): void {
    this.assertOpen();
    if (!this.ready) throw new Error('GUI transport is not ready for commands');
  }

  async drain(): Promise<void> {
    this.seal();
    await this.closed;
    await Promise.allSettled(this.pending);
    if (this.keeper) clearInterval(this.keeper);
  }

  handle(value: unknown): Promise<void> {
    if (this.sealed || !this.ready || !value || typeof value !== 'object' || Array.isArray(value)) return Promise.reject(new Error('GUI control refused'));
    const fields = ['type', 'version', 'nonce', 'connectionId', 'requestId', 'workspaceId', 'generation', 'hostname', 'port'];
    if (Object.keys(value).length !== fields.length || !Object.keys(value).every(key => fields.includes(key))
      || !('type' in value) || value.type !== 'workspace.gui.egress.authorize' || !('version' in value) || value.version !== 1
      || !('nonce' in value) || value.nonce !== this.nonce || !('connectionId' in value) || value.connectionId !== this.connectionId
      || !('workspaceId' in value) || value.workspaceId !== this.binding.workspaceId
      || !('generation' in value) || value.generation !== this.binding.generation
      || !('requestId' in value) || typeof value.requestId !== 'string' || !/^[1-9]\d{0,15}$/.test(value.requestId)
      || !Number.isSafeInteger(Number(value.requestId)) || Number(value.requestId) !== this.sequence + 1
      || !('hostname' in value) || typeof value.hostname !== 'string' || value.hostname.length > 253
      || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value.hostname)
      || !('port' in value) || value.port !== 443 || this.pending.size >= 32) return Promise.reject(new Error('Invalid GUI control'));
    this.sequence++;
    // Capture primitives before accepting any asynchronous current-authority read.
    const request = Object.freeze({ type: 'workspace.gui.egress.authorized', version: 1, nonce: this.nonce,
      connectionId: this.connectionId, requestId: value.requestId, workspaceId: this.binding.workspaceId,
      generation: this.binding.generation, hostname: value.hostname, port: 443 });

    return this.track(async () => {
      await this.current();
      this.assertOpen();
      await this.send({ ...request, allowed: true, expiresAt: new Date(this.originalExpiry).toISOString() });
      this.assertOpen();
    });
  }

  private async current(transportOnly = false): Promise<void> {
    const verify = transportOnly ? this.service.verifyGuiRunnerTransportCredential : this.service.verifyGuiRunnerCredential;
    if (!verify) throw new Error('GUI verification is unavailable');
    const credential = await verify.call(this.service, this.token), run = credential.run;
    const active = transportOnly ? ['starting', 'running'].includes(run.status) : run.status === 'running';
    if (!run.durable || run.gui !== true || !active || run.id !== this.binding.workspaceId
      || run.userId !== this.binding.userId || run.parentRunId !== this.binding.parentRunId || run.generation !== this.binding.generation
      || Date.parse(credential.expiresAt) !== this.originalExpiry) throw new Error('GUI runner authority changed');
  }

  private assertOpen(): void {
    if (this.sealed || this.ws.readyState !== WebSocket.OPEN || Date.now() >= this.originalExpiry) throw new Error('GUI authority is closed');
  }

  private send(frame: unknown): Promise<void> {
    this.assertOpen();
    return new Promise<void>((resolve, reject) => { this.ws.send(JSON.stringify(frame), error => error ? reject(error) : resolve()); });
  }

  private track(work: () => Promise<void>): Promise<void> {
    if (this.sealed) return Promise.reject(new Error('GUI authority is sealed'));
    const task = Promise.resolve().then(work);
    this.pending.add(task);
    this.keeper ??= setInterval(() => { void this.ws; void this.pending.size; }, 1000);
    void task.finally(() => {
      this.pending.delete(task); if (!this.pending.size && this.keeper) { clearInterval(this.keeper); this.keeper = undefined; }
    }).catch(() => undefined);

    return task;
  }
}

/**
 * Implements the WebSocketAdapter interface using the `ws` library to provide 
 * WebSocket functionality in the application. This adapter manages WebSocket 
 * connections, handles incoming messages, and supports lifecycle events like 
 * connection and disconnection.
 */
@injectable()
export class WSAdapter implements WebSocketAdapter {
  private readonly wss: WebSocketServer;
  private readonly inputWss = new WebSocketServer({ noServer: true, maxPayload: 65_536, perMessageDeflate: false });
  private readonly inputConnections = new Map<string, number>();
  private readonly transcriptionWss = new WebSocketServer({ noServer: true, maxPayload: 393_216, perMessageDeflate: false });
  // A TCP read can contain many paced PCM frames after transport scheduling stalls.
  // Yield between frames so authorized dispatch can drain before admitting the next.
  private readonly liveWss = new WebSocketServer({
    noServer: true,
    maxPayload: 180_224, // A single camera command. Other commands retain their 16 KiB limit below.
    perMessageDeflate: false,
    allowSynchronousEvents: false
  });
  private readonly httpServer: Server;
  private disconnecting?: Promise<void>;
  private draining = false;
  private readonly guiSockets = new Map<WebSocket, Promise<void>>();
  private readonly guiContexts = new Set<WorkspaceGuiSocketAuthorization>();
  private readonly guiAccepted = new Set<Promise<unknown>>();
  private guiKeeper?: ReturnType<typeof setInterval>;

  private closeCallback?: (socket: SocketWrapper) => void | Promise<void>;
  private messageCallback?: (message: WebSocketMessage, socket: SocketWrapper) => void | Promise<void>;

  constructor(
    @inject(RootTypes.Server) httpServer: Server,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(RootTypes.WebSocketAuthService) private readonly webSocketAuthService: WebSocketAuthService,
    @inject(WorkspaceTypes.WorkspaceRunAppService) private readonly workspaceRunAppService: WorkspaceRunAppService,
    @inject(CoreTypes.LiveTranscriptionAppService) private readonly transcriptionService: LiveTranscriptionAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.VoiceSessionAppServiceFactory) @optional() private readonly voiceSessions?: () => VoiceSessionAppService,
    @inject(AuthTypes.WebSocketRenewalService) @optional() private readonly socketRenewal?: WebSocketRenewalService,
    @inject(SharedTypes.MachineWebSocketUpgradeEndpoint) @optional() private readonly machineEndpoint?: WebSocketUpgradeEndpoint,
    @inject(SharedTypes.DesktopVideoTransport) @optional() private readonly desktopVideo?: DesktopVideoTransport,
    @inject(DesktopInputServiceFactory) @optional() private readonly inputService?: () => WorkspaceGuiHumanService,
  ) {
    this.wss = new WebSocketServer({ noServer: true });
    this.httpServer = httpServer;
  }

  /**
   * Sets up the WebSocket server by handling the upgrade event and emitting a connection event.
   */
  public setup(): void {
    this.loggerService.info('Setting up WebSocket server...');
    this.httpServer.on('upgrade', (request, socket, head) => {
      if (this.draining) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();

        return;
      }

      if (this.machineEndpoint?.tryUpgrade(request, socket, head)) return;

      const requestUrl = parseWebSocketRequestUrl(request.url);
      const pathname = requestUrl?.pathname;
      const route = this.resolveRoute(pathname);
      if (pathname === '/session' && requestUrl?.searchParams.get('desktopInput') === '1') {
        const origin = request.headers.origin;
        if (!this.inputService || !origin || !resolveConfiguredHttpOrigins(this.configService).includes(origin) ||
            this.inputWss.clients.size >= 128) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          return;
        }
        this.inputWss.handleUpgrade(request, socket, head, ws => { void this.openDesktopInput(ws, request); });
        return;
      }
      const platform = getWebSocketQueryParam(requestUrl, 'platform');
      const googleVoice = route === 'realtime' && (platform === 'google' || platform === 'vertex');

      if (route === 'realtime/transcriptions' || route === 'live' || googleVoice) {
        const origin = request.headers.origin;

        if ((origin && !resolveConfiguredHttpOrigins(this.configService).includes(origin))
          || (!origin
            && !request.headers.authorization)) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();

          return;
        }
      }

      this.loggerService.debug(`WebSocket upgrade request for pathname: ${pathname}`);

      this.loggerService.info(`Upgrading to WebSocket...`);
      const server = route === 'live' ? this.liveWss : route === 'realtime/transcriptions' ? this.transcriptionWss : this.wss;
      server.handleUpgrade(request, socket, head, ws => {
        this.wss.emit('connection', ws, request, route);
      });
    });
  }

  /**
   * Registers a callback function to be called when a new WebSocket connection is established.
   * @param callback - The function to be called when a new WebSocket connection is established.
   * The function takes a single argument, a custom socket object that wraps the WebSocket object.
   */
  public onConnection(callback: (socket: SocketWrapper) => void | Promise<void>) {
    this.wss.on('connection', async (ws: WebSocket, req: IncomingMessage, route: string) => {
      // The client can send its first protocol frame as soon as the HTTP upgrade
      // completes, while authentication and route registration are still awaiting I/O.
      // Pause the transport synchronously so that frame remains buffered until the
      // authenticated message handler is installed.
      ws.pause();
      const connectionId = uuidv4();
      const requestUrl = parseWebSocketRequestUrl(req.url);
      const platform = getWebSocketQueryParam(requestUrl, 'platform');
      const conversationId = getWebSocketQueryParam(requestUrl, 'conversationId');
      const sessionId = getWebSocketQueryParam(requestUrl, 'sessionId');
      const accessToken = getWebSocketQueryParam(requestUrl, 'token');
      ws.on('error', () => ws.terminate());

      if (route === 'live' && (accessToken || (platform && !['openai', 'azure', 'familiar', 'google', 'meta'].includes(platform)))) {
        ws.close(1008, 'Invalid voice connection options');
        ws.resume();

        return;
      }
      if (route === 'realtime/transcriptions' && (accessToken || (platform && platform !== 'openai'))) {
        ws.close(1008, 'Invalid transcription connection options');
        ws.resume();

        return;
      }

      let closeInitiatedBy: 'server' | 'peer_or_network' = 'peer_or_network';

      const closeSocket = (code?: number, reason?: string) => {
        closeInitiatedBy = 'server';
        ws.resume();
        ws.close(code, reason);
      };

      ws.once('close', (code, reason) => {
        this.loggerService.info('[WSAdapter] WebSocket connection closed', {
          connectionId,
          route,
          platform: platform ?? null,
          conversationId: conversationId ?? null,
          sessionId: sessionId ?? null,
          code,
          reason: route === 'realtime/transcriptions' ? null : reason.toString('utf8') || null,
          initiatedBy: closeInitiatedBy,
          wasClean: code === 1000 || code === 1001,
        });
      });

      this.loggerService.debug(`New WebSocket connection with ID: ${connectionId}`);
      this.loggerService.debug(`Platform for external websocket connection: ${platform}`);
      this.loggerService.debug(`Route for websocket connection: ${route}`);

      if (route === 'realtime' || route === 'realtime/translations') {
        this.loggerService.info('[WSAdapter] Incoming realtime websocket connection', {
          connectionId,
          route,
          platform: platform ?? null,
          conversationId: conversationId ?? null,
          hasAccessTokenQuery: Boolean(accessToken),
          hasAuthorizationHeader: Boolean(req.headers['authorization']),
          hasCookieHeader: Boolean(req.headers['cookie']),
          sessionId: sessionId ?? null,
          pathname: requestUrl?.pathname ?? null,
        });
      }

      if (route === "runner") {
        const runnerAuthorization = req.headers.authorization;
        const runToken = typeof runnerAuthorization === 'string'
          ? /^Bearer ([^\s]+)$/.exec(runnerAuthorization)?.[1]
          : undefined;

        if (!runToken) {
          this.loggerService.warn('Runner connection is missing authorization');
          closeSocket(1008, "Unauthorized: Missing runner credential");

          return;
        }

        let run: WorkspaceRun;
        let guiCredential: { readonly run: WorkspaceRun; readonly expiresAt: string } | undefined;
        const runnerCapabilities = new Set(String(req.headers['x-gaia-workspace-capabilities'] ?? '').split(','));
        const guiRequested = runnerCapabilities.has('gui_delivery_v1');
        const guiNonce = req.headers['x-gaia-gui-nonce'];
        const guiClosed = guiRequested ? new Promise<void>(resolve => ws.once('close', () => resolve())) : undefined;
        if (guiClosed) {
          this.guiSockets.set(ws, guiClosed); this.retainGuiKeeper();
          void guiClosed.then(() => { this.guiSockets.delete(ws); this.clearGuiKeeperIfSettled(); });
        }

        try {
          if (guiRequested) {
            if (typeof guiNonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(guiNonce)
              || !this.workspaceRunAppService.verifyGuiRunnerTransportCredential) throw new Error('GUI runner protocol is unavailable');
            const verify = this.workspaceRunAppService.verifyGuiRunnerTransportCredential;
            guiCredential = await this.retainGuiWork(() => verify.call(this.workspaceRunAppService, runToken));
            run = guiCredential.run;
          } else run = await this.workspaceRunAppService.verifyRunTokenAndGetRun(runToken, 'standard-socket');
          if (run.durable) {
            const capabilities = new Set(String(req.headers['x-gaia-workspace-capabilities'] ?? '').split(','));
            const compatible = req.headers['x-gaia-workspace-protocol'] === '2'
              && req.headers['x-gaia-workspace-generation'] === String(run.generation)
              && ['command_journal', 'async_exec', 'credential_renewal'].every(value => capabilities.has(value));
            if (!compatible) throw new Error('Durable workspace executor protocol is required');
          }
        } catch (err: any) {
          if (guiRequested) { closeSocket(1008, 'Unauthorized: GUI runner credential refused'); return; }
          this.loggerService.warn(`Runner connection: ${err.message}`);
          closeSocket(1008, `Unauthorized: ${err.message}`);

          return;
        }

        const workspaceBinding = run.durable || run.runnerProvider === 'docker' ? Object.freeze({
          workspaceId: run.id, userId: run.userId, durable: Boolean(run.durable),
          generation: workspaceRunnerGeneration(run), parentRunId: run.parentRunId,
        }) : undefined;
        let gui: WorkspaceGuiSocketAuthorization | undefined;
        // Auth succeeded, construct SocketWrapper with userId from run
        const customSocket: SocketWrapper = {
          connectionId,
          conversationId,
          platform,
          userId: run.userId,
          sessionId,
          route,
          runId: run.id,
          ...(workspaceBinding ? { workspaceGeneration: workspaceBinding.generation, workspaceParentRunId: workspaceBinding.parentRunId } : {}),
          ...(guiCredential ? { workspacePrivateGui: true as const } : {}),
          assertAuthorized: workspaceBinding ? () => assertWorkspaceSocketAuthorized(guiRequested ? {
            verifyRunTokenAndGetRun: async token => {
              // Routing visibility is not command authority: generic dispatch stays running-only too.
              if (!gui) throw new Error('GUI command verification is unavailable');
              gui.assertCommandReady();
              const verify = this.workspaceRunAppService.verifyGuiRunnerCredential;
              if (!verify) throw new Error('GUI command verification is unavailable');
              const current = await verify.call(this.workspaceRunAppService, token);
              gui.assertCommandReady();
              return current.run;
            },
          } : this.workspaceRunAppService, runToken, workspaceBinding) : undefined,
          send: (message) => ws.send(message),
          on: (event, fn) => ws.on(event, fn),
          close: (code, reason) => closeSocket(code, reason)
        };

        if (guiRequested && (this.draining || ws.readyState !== WebSocket.OPEN)) { closeSocket(1012, 'service_restart'); return; }
        try {
          gui = guiCredential && typeof guiNonce === 'string'
            ? new WorkspaceGuiSocketAuthorization(ws, this.workspaceRunAppService, runToken, guiNonce, connectionId, guiCredential, guiClosed) : undefined;
          if (gui) {
            const context = gui; this.guiContexts.add(context); this.retainGuiKeeper();
            void guiClosed?.then(async () => {
              await context.drain(); this.guiContexts.delete(context); this.clearGuiKeeperIfSettled();
            });
          }
          const registration = gui
            ? this.retainGuiWork(() => Promise.resolve(callback(customSocket))) : Promise.resolve(callback(customSocket));
          const ready = gui ? gui.start(registration) : registration;
          const publishers = new Map<number, DesktopVideoPublisher>();
          if (gui && this.desktopVideo && runnerCapabilities.has('gui_video_v1')) {
            const authority = gui;
            const separateCursor = runnerCapabilities.has('gui_video_local_cursor_v1');
            for (const [rateBits, frameRate] of ([12, 60, 30] as const).entries()) {
              if (frameRate !== 12 && !runnerCapabilities.has('gui_video_' + frameRate + '_v1')) continue;
              for (const localCursor of separateCursor ? [false, true] : [false]) {
                const binding = { ...authority.videoBinding, frameRate, localCursor };
                if (this.desktopVideo.providerForProfile?.(run.placement?.profileId ?? '') === 'livekit') {
                  if (runnerCapabilities.has('gui_video_livekit_v1')) {
                    const demand = new LiveKitDesktopDemand(this.desktopVideo, binding, ws, connectionId,
                      customSocket.assertAuthorized!, () => authority.assertCommandReady());
                    void ready.then(() => demand.listen()).catch(() => {});
                  }
                } else {
                  const publisher = new DesktopVideoPublisher(this.desktopVideo, binding, ws, connectionId,
                    customSocket.assertAuthorized!, () => authority.assertCommandReady());
                  publishers.set(rateBits * 2 + Number(localCursor), publisher);
                  void ready.then(() => publisher.listen(!separateCursor)).catch(() => {});
                }
              }
            }
          }
          this.bindAuthenticatedSocket(ws, customSocket, ready, closeSocket, { gui, publishers });
        } catch { gui?.seal(); closeSocket(1008, 'GUI runner context is unavailable'); }

        return;
      }

      if (route === 'bot') {
        if (!isWebSocketBotPlatform(platform) || accessToken) {
          closeSocket(1008, 'Unauthorized: Invalid bot delivery connection');

          return;
        }
        try {
          const authResult = await this.webSocketAuthService.validateBotDeliveryKey(
            req.headers.authorization,
            platform,
          );
          const customSocket: SocketWrapper = {
            connectionId,
            platform,
            userId: authResult.serviceUserId,
            botServiceUserId: authResult.serviceUserId,
            botApiKeyId: authResult.apiKeyId,
            route,
            send: message => ws.send(message),
            on: (event, fn) => ws.on(event, fn),
            close: (code, reason) => closeSocket(code, reason),
            assertAuthorized: () => this.webSocketAuthService.assertBotDeliverySessionActive(
              authResult.serviceUserId,
              authResult.apiKeyId,
            ),
          };
          this.bindAuthenticatedSocket(
            ws,
            customSocket,
            Promise.resolve(callback(customSocket)),
            closeSocket,
          );
        } catch {
          closeSocket(1008, 'Unauthorized: Invalid bot delivery credential');
        }

        return;
      }

      try {
        if (route === 'session') {
          this.loggerService.info('[WSAdapter] Starting /session websocket auth', {
            connectionId,
            route,
            platform: platform ?? null,
            hasAuthorizationHeader: !!req.headers['authorization'],
            hasAccessTokenQuery: !!accessToken,
            sessionId: sessionId ?? null,
            pathname: requestUrl?.pathname ?? null,
          });
        }

        const authResult = route === 'local-agent'
          ? await this.authenticateLocalAgentWebSocket(req, accessToken, sessionId)
          : await this.authenticateWebSocketUser(req);
        const userId = authResult.userId;
        const renewalRequested = route !== 'local-agent' && this.socketRenewal
          && this.configService.getOptionalBoolean('auth.websocketRenewal.enabled') !== false
          && getWebSocketQueryParam(requestUrl, 'authRenewal') === '1';
        const authority = renewalRequested ? this.webSocketAuthService.humanAuthority(req.headers.authorization, req.headers.cookie) : undefined;
        const authorization = authority && this.socketRenewal ? new WebSocketConnectionAuthorization(connectionId, route, authority,
          this.socketRenewal, value => this.webSocketAuthService.assertHumanSessionActive(value)) : undefined;
        observeLatency(this.loggerService, 'socket.authorization.negotiated', { connectionId, scope: route, enabled: Boolean(authorization) });

        if (route === 'realtime' || route === 'realtime/translations') {
          this.loggerService.info('[WSAdapter] realtime websocket auth succeeded', {
            connectionId,
            userId: userId ?? null,
            platform: platform ?? null,
            conversationId: conversationId ?? null,
          });
        }

        if (route === 'session') {
          this.loggerService.info('[WSAdapter] /session websocket auth succeeded', {
            connectionId,
            route,
            userId: userId ?? null,
            platform: platform ?? null,
            sessionId: sessionId ?? null,
          });
        }

        this.loggerService.info(`WebSocket connection validated for user ID: ${userId}, session ID: ${sessionId}`);

        if (!userId) {
          this.loggerService.warn('WebSocket connection could not be associated with a user');
          closeSocket(1008, "Unauthorized: Invalid token");

          return;
        }

        this.loggerService.info(`WebSocket connection established with ID: ${connectionId} for user ID: ${userId}`);

        let localBearer: string | undefined;
        const customSocket: SocketWrapper = {
          connectionId,
          conversationId,
          platform,
          userId,
          actorServiceUserId: authResult.kind === 'user' ? authResult.actorServiceUserId : undefined,
          actorApiKeyId: authResult.kind === 'user' ? authResult.actorApiKeyId : undefined,
          sessionId,
          route,
          send: (message) => ws.send(message),
          on: (event, fn) => ws.on(event, fn),
          close: (code, reason) => closeSocket(code, reason),
          assertAuthorized: authorization ? () => authorization.assertAuthorized() : async () => {
            const current = route === 'local-agent'
              ? await this.authenticateLocalAgentWebSocket(req, accessToken, sessionId, localBearer)
              : await this.authenticateWebSocketUser(req);

            if (current.userId !== userId) {
              throw new Error('WebSocket authority changed');
            }
          },
        };

        this.bindAuthenticatedSocket(
          ws,
          customSocket,
          Promise.resolve(callback(customSocket)),
          closeSocket,
          {
            authorization,
            renewLocalAgent: route === 'local-agent' ? async token => {
              await customSocket.assertAuthorized!();
              const next = await this.authenticateLocalAgentWebSocket(req, undefined, sessionId, token);
              if (next.userId !== userId) throw new Error('Local agent authority changed');
              localBearer = token;
            } : undefined,
          },
        );
      } catch (error: any) {
        if (route === 'realtime' || route === 'realtime/translations') {
          this.loggerService.warn('[WSAdapter] realtime websocket auth failed', {
            connectionId,
            route,
            platform: platform ?? null,
            conversationId: conversationId ?? null,
            hasAuthorizationHeader: Boolean(req.headers['authorization']),
            hasAccessTokenQuery: Boolean(accessToken),
            hasCookieHeader: Boolean(req.headers['cookie']),
            sessionId: sessionId ?? null,
            pathname: requestUrl?.pathname ?? null,
            error: error?.message ?? String(error),
          });
        }

        if (route === 'session') {
          this.loggerService.warn('[WSAdapter] /session websocket auth failed', {
            connectionId,
            route,
            platform: platform ?? null,
            hasAuthorizationHeader: !!req.headers['authorization'],
            hasAccessTokenQuery: !!accessToken,
            sessionId: sessionId ?? null,
            pathname: requestUrl?.pathname ?? null,
            error: error?.message ?? String(error),
          });
        }

        this.loggerService.warn(`WebSocket token validation failed: ${error.message}`);
        closeSocket(1008, "Unauthorized: Invalid token");

        return;
      }
    });
  }

  /**
   * Registers a callback to be called when a message is received from a WebSocket client.
   * @param callback - The function to be called when a message is received.
   * @param socket - The WebSocket client that sent the message.
   */
  public onMessage(callback: (message: WebSocketMessage, socket: SocketWrapper) => void | Promise<void>) {
    this.messageCallback = callback;
  }

  /**
   * Registers a callback function to be invoked when a WebSocket connection is closed.
   *
   * @param callback - A function that takes an `ISocketWrapper` instance as an argument.
   */
  public onClose(callback: (socket: SocketWrapper) => void | Promise<void>) {
    this.closeCallback = callback;
  }

  public disconnect(): Promise<void> {
    if (this.disconnecting)
      return this.disconnecting;

    this.draining = true;
    this.disconnecting = this.disconnectSockets();

    return this.disconnecting;
  }

  private retainGuiKeeper(): void {
    this.guiKeeper ??= setInterval(() => { void this.guiSockets.size; void this.guiContexts.size; void this.guiAccepted.size; }, 1000);
  }

  private clearGuiKeeperIfSettled(): void {
    if (!this.guiSockets.size && !this.guiContexts.size && !this.guiAccepted.size && this.guiKeeper) {
      clearInterval(this.guiKeeper); this.guiKeeper = undefined;
    }
  }

  private retainGuiWork<T>(work: () => Promise<T>): Promise<T> {
    if (this.draining) return Promise.reject(new Error('GUI server is shutting down'));
    const task = Promise.resolve().then(work);
    this.guiAccepted.add(task);
    this.retainGuiKeeper();
    void task.finally(() => { this.guiAccepted.delete(task); this.clearGuiKeeperIfSettled(); }).catch(() => undefined);
    return task;
  }
  private async disconnectSockets(): Promise<void> {
    for (const context of this.guiContexts) context.seal();
    const errors: unknown[] = [];
    try { await this.disconnectOrdinarySockets(); } catch (error) { errors.push(error); }
    // Also reached when original logging/setup/ordinary transport shutdown throws.
    for (const socket of this.guiSockets.keys()) {
      try { socket.close(1012, 'service_restart'); } catch (error) { errors.push(error); }
    }
    await Promise.allSettled(this.guiSockets.values());
    await Promise.allSettled([...this.guiContexts].map(context => context.drain()));
    while (this.guiAccepted.size) await Promise.allSettled(this.guiAccepted);
    this.clearGuiKeeperIfSettled();
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Original socket shutdown failed', { cause: errors[0] });
  }

  private async disconnectOrdinarySockets(): Promise<void> {
    this.loggerService.info(`Closing WebSocket server...`);

    for (const client of this.wss.clients) {
      client.close(1012, "service_restart");
    }

    this.wss.close();

    for (const client of this.transcriptionWss.clients)
      client.terminate();

    this.transcriptionWss.close();

    // The last client may already have closed while its recording is finalizing.
    // Await the service even when there are no remaining Live sockets.
    try {
      await this.voiceSessions?.().drain();
    }
    catch {
      this.loggerService.warn('Voice shutdown exceeded its drain deadline; durable spool remains recoverable.');
    }
    for (const client of this.liveWss.clients)
      client.close(1012, 'service_restart');

    for (const client of this.inputWss.clients) client.terminate();
    this.inputWss.close();
    this.liveWss.close();
    await this.machineEndpoint?.close();
  }

  private bindAuthenticatedSocket(
    ws: WebSocket,
    socket: SocketWrapper,
    connectionReady: Promise<void>,
    closeSocket: (code?: number, reason?: string) => void,
    options: {
      authorization?: WebSocketConnectionAuthorization;
      gui?: WorkspaceGuiSocketAuthorization;
      publishers?: ReadonlyMap<number, DesktopVideoPublisher>;
      renewLocalAgent?: (token: string) => Promise<void>;
    } = {},
  ): void {
    const { authorization, gui, publishers, renewLocalAgent } = options;
    let messageQueue = Promise.resolve();
    let expectedPair: WorkspaceWheelReplyPair | undefined;
    let precedingWheel: WorkspaceWheelReplyPair | undefined;
    let closedGui = false;
    if (gui && socket.workspacePrivateGui && socket.route === 'runner' && socket.runId && socket.assertAuthorized) {
      socket.expectWheelReceiptReplies = pair => {
        if (closedGui || expectedPair || ws.readyState !== WebSocket.OPEN) return;
        expectedPair = pair;
        return () => {
          if (expectedPair === pair) expectedPair = undefined;
          if (precedingWheel === pair) precedingWheel = undefined;
        };
      };
    }
    let liveAudioQueue = Promise.resolve();
    let videoPending = 0;
    let videoBytes = 0;
    let renewalQueue = Promise.resolve();
    let authorizationDeadline: ReturnType<typeof setTimeout> | undefined;

    const armAuthorizationDeadline = (expiresAt: number) => {
      clearTimeout(authorizationDeadline);
      authorizationDeadline = setTimeout(() => {
        if (!authorization || ws.readyState !== WebSocket.OPEN)
          return;

        void authorization.assertAuthorized().then(() => armAuthorizationDeadline(authorization.offer().payload.expiresAt))
          .catch(() => closeSocket(1008, 'Unauthorized: socket credential expired'));
      }, Math.max(1, expiresAt - Date.now()));
      authorizationDeadline.unref?.();
    };

    let queuedBytes = 0;
    let queuedFrames = 0;
    let liveAuthorityCheck: Promise<void> | undefined;
    const transcription = socket.route === 'realtime/transcriptions';
    const live = socket.route === 'live';

    const rejectVoiceInput = (limit: VoiceInputLimit) => {
      try {
        this.loggerService.warn('Voice input limit exceeded', { connectionId: socket.connectionId, ...limit });
      }
      catch {
        // A diagnostic failure must not interrupt the close handshake.
      }

      closeSocket(1009, 'Voice input limit exceeded');
      void this.voiceSessions?.().close(socket.connectionId);
    };
    const microphone = live ? new LiveMicrophoneIngress(ws, rejectVoiceInput) : undefined;

    const currentLiveAuthority = () => {
      // Coalesce only overlapping reads. A later frame must check current authority again.
      if (!liveAuthorityCheck) {
        liveAuthorityCheck = connectionReady.then(() => socket.assertAuthorized?.()).finally(() => {
          liveAuthorityCheck = undefined;
        });
      }
      void liveAuthorityCheck.catch(() => undefined);
      return liveAuthorityCheck;
    };

    const dispatchAuthorizedFrame = async (message: WebSocketMessage, isBinary: boolean, guiControl: boolean) => {
      if (live && !isBinary && (message === null || typeof message !== 'object' || Array.isArray(message))) {
        const payload = { code: 'voice_invalid_json', message: 'Voice commands must be JSON objects.', fatal: true };
        if (!this.voiceSessions?.().reportError(socket.connectionId, payload))
          socket.send(JSON.stringify({ version: 1, type: 'voice.error', payload }));
        closeSocket(1008, 'Malformed voice command');
        return;
      }
      if (guiControl) {
        try {
          if (!gui) throw new Error('GUI control was not negotiated');
          await gui.handle(message);
        } catch {
          gui?.seal();
          closeSocket(1008, 'GUI control refused');
        }
        return;
      }
      if (transcription)
        await this.transcriptionService.handle(socket.connectionId, socket.userId!, message);
      else
        await this.messageCallback?.(message, socket);
    };

    if (live)
      socket.send = message => {
        if (ws.readyState !== WebSocket.OPEN)
          return;

        if (ws.bufferedAmount > 96_000) {
          closeSocket(1013, 'Voice output overload');

          return;
        }

        ws.send(message);
      };

    if (transcription) {
      this.transcriptionService.open(socket.connectionId, socket.userId!, event => {
        if (ws.readyState !== WebSocket.OPEN)
          return;

        if (ws.bufferedAmount > 524_288) {
          closeSocket(1008, 'Transcription output backpressure');

          return;
        }

        ws.send(JSON.stringify(event));
      }, () => closeSocket(1000, 'Transcription closed'));
    }

    const authorityIntervalMs = gui ? 5_000 : 20_000;
    const authorityTimer = socket.assertAuthorized
      ? setInterval(() => {
        void (gui ? gui.observe() : socket.assertAuthorized?.())?.catch(() => {
          closeSocket(1008, 'Unauthorized: session is no longer active');
        });
      }, authorityIntervalMs)
      : undefined;
    authorityTimer?.unref?.();
    void connectionReady.catch(error => {
      this.loggerService.warn("WebSocket connection initialization failed", {
        route: socket.route,
        error: error instanceof Error ? error.name : "unknown_error",
      });
      closeSocket(1011, "Connection initialization failed");
    });

    ws.on('message', (message: RawData | string, isBinary: boolean) => {
      const bytes = wireBytes(message);

      if (gui && isBinary) {
        try {
          publishDesktopFrame(message, publishers);
        } catch { closeSocket(1008, 'Invalid desktop media'); }
        return;
      }

      if (live && ws.readyState !== WebSocket.OPEN)
        return;

      const audio = isBinary ? microphone : undefined;

      if (audio && !audio.admit(bytes))
        return;

      const liveCommand = live && !isBinary ? this.normalizeMessage(message, false) : undefined;
      const video = liveCommand && frameType(liveCommand) === 'voice.input.video';
      // TCP can deliver several small interdependent H.264 pictures together.
      // Bound both the burst and its age without using audio or control budgets.
      if (video && (videoPending >= 6 || videoBytes + bytes > 180_224)) return;
      const videoDeadline = video ? performance.now() + 120 : undefined;
      if (live && !isBinary && !video && (bytes > 16_384 || queuedBytes + bytes > 32_768 || queuedFrames >= 32)) {
        rejectVoiceInput({ binary: false, incomingBytes: bytes, queuedBytes, queuedFrames });

        return;
      }
      if (transcription
        && (bytes > (isBinary ? 65_536 : 393_216) || queuedBytes + bytes > 524_288
          || queuedFrames >= 128)) {
        closeSocket(1009, 'Transcription input limit exceeded');
        this.transcriptionService.close(socket.connectionId, socket.userId!);

        return;
      }

      if (video) {
        videoPending++;
        videoBytes += bytes;
      } else if (!audio) {
        queuedBytes += bytes;
        queuedFrames++;
      }

      if (socket.route === 'realtime' || socket.route === 'realtime/translations') {
        this.loggerService.debug('[WSAdapter] realtime websocket message received', {
          connectionId: socket.connectionId,
          isBinary,
          messageLength: Buffer.isBuffer(message) ? message.length : message.toString().length,
        });
      }

      const normalized = liveCommand ?? this.normalizeMessage(message, isBinary);
      const type = frameType(normalized);
      const guiControl = type?.startsWith('workspace.gui.') === true;
      if (guiControl && (isBinary || bytes > 4096 || queuedFrames > 32)) {
        queuedBytes -= bytes; queuedFrames--; gui?.seal(); closeSocket(1009, 'GUI control limit exceeded'); return;
      }
      // At most two adjacent, registered replies can overlap. Any intervening
      // command or authorization frame stays ordered and consumes the opportunity.
      const pair = expectedPair;
      const parallelReceipt = pair && precedingWheel === pair && queuedFrames === 2
        && matchesWheelReceipt(normalized, socket.runId, pair) && pair.isCurrent(true) ? pair : undefined;
      precedingWheel = pair && queuedFrames === 1 && runnerReply(normalized, socket.runId, pair.wheelId, 'gui_scroll')
        ? pair : undefined;
      const renewal = authorization !== undefined && !isBinary && type === 'connection.auth.renew';
      const authority = live && !renewal ? currentLiveAuthority() : undefined;

      // Typed input performs durable writes. Keep PCM ordered independently so
      // those writes cannot accumulate microphone audio or trip the input bound.
      // Both lanes still await current authority and have bounded input queues.
      const predecessor = renewal ? renewalQueue : live && isBinary ? liveAudioQueue : messageQueue;
      const processing = (parallelReceipt ? Promise.resolve() : predecessor)
        .catch(() => undefined)
        .then(async () => {
          await connectionReady;

          if (closedGui || ((transcription || live || socket.route === 'realtime' || parallelReceipt) && ws.readyState !== WebSocket.OPEN))
            return;

          try {
            // Connection credentials are consumed here, never routed to tools or message listeners.
            if (type === 'local_agent_auth_renew') {
              const renewCredentials = async () => {
                if (!renewLocalAgent || isBinary || bytes > 8192 || !normalized || typeof normalized !== 'object'
                  || !('token' in normalized) || typeof normalized.token !== 'string' || !normalized.token)
                  throw new Error('Invalid renewal');
                await renewLocalAgent(normalized.token);
                if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'local_agent_auth_renewed' }));
              };
              await renewCredentials();
              return;
            }
            if (renewal && authorization) {
              await this.renewFrameAuthorization(normalized, authorization, ws, socket, armAuthorizationDeadline);

              return;
            }

            await this.assertFrameAuthorized(authority, authorization, socket);
          } catch (error) {
            this.loggerService.warn('WebSocket session is no longer authorized', {
              connectionId: socket.connectionId,
              route: socket.route,
              error: error instanceof Error ? error.name : 'unknown_error',
            });
            if (gui) closedGui = true;
            closeSocket(1008, 'Unauthorized: session is no longer active');

            return;
          }
          if (closedGui || (parallelReceipt && (ws.readyState !== WebSocket.OPEN || expectedPair !== parallelReceipt
            || !parallelReceipt.isCurrent(false)))) return;
          if (live && ws.readyState !== WebSocket.OPEN)
            return;

          if (videoDeadline === undefined || performance.now() <= videoDeadline)
            await dispatchAuthorizedFrame(normalized, isBinary, guiControl);
        }).finally(() => {
          if (video) {
            videoPending--;
            videoBytes -= bytes;
          } else if (audio)
            audio.release(bytes);
          else {
            queuedBytes -= bytes;
            queuedFrames--;
          }
        });

      if (renewal)
        renewalQueue = processing;
      else if (live && isBinary)
        liveAudioQueue = processing;
      else if (parallelReceipt)
        messageQueue = Promise.allSettled([predecessor, processing]).then(() => undefined);
      else
        messageQueue = processing;

      void processing.catch(() => undefined);
    });

    ws.on('close', () => {
      if (gui) closedGui = true;
      precedingWheel = expectedPair = undefined;
      gui?.seal();
      microphone?.dispose();
      authorization?.close();
      clearTimeout(authorizationDeadline);

      if (live)
        void this.voiceSessions?.().close(socket.connectionId);
      if (transcription)
        this.transcriptionService.close(socket.connectionId, socket.userId!);
      if (authorityTimer)
        clearInterval(authorityTimer);

      this.loggerService.info(`Closing WebSocket connection with ID: ${socket.connectionId}`);
      void Promise.allSettled([connectionReady, messageQueue, liveAudioQueue, renewalQueue, gui?.drain()])
        .then(() => this.closeCallback?.(socket))
        .catch(() => undefined);
    });

    void connectionReady.then(
      () => {
        try {
          if (authorization && ws.readyState === WebSocket.OPEN) {
            const offer = authorization.offer();
            armAuthorizationDeadline(offer.payload.expiresAt);
            socket.send(JSON.stringify(offer));
          }
        }
        catch {
          closeSocket(1008, 'Socket authorization could not be renewed');
        }

        ws.resume();
      },
      () => ws.resume(),
    );
  }

  private async renewFrameAuthorization(
    message: WebSocketMessage,
    authorization: WebSocketConnectionAuthorization,
    ws: WebSocket,
    socket: SocketWrapper,
    armDeadline: (expiresAt: number) => void,
  ): Promise<void> {
    const input = message as { id: string; payload: { grant: string } };
    const result = await authorization.renew({ id: input.id, grant: input.payload?.grant });

    if (ws.readyState !== WebSocket.OPEN)
      return;

    armDeadline(result.payload.expiresAt);
    socket.send(JSON.stringify(result));
    observeLatency(this.loggerService, 'socket.authorization.renewed', {
      connectionId: socket.connectionId,
      scope: socket.route,
      revision: result.payload.revision,
      expiresAt: result.payload.expiresAt
    });
  }

  private async assertFrameAuthorized(
    authority: Promise<void> | undefined,
    authorization: WebSocketConnectionAuthorization | undefined,
    socket: SocketWrapper,
  ): Promise<void> {
    if (!authority) {
      await socket.assertAuthorized?.();

      return;
    }

    try {
      await authority;
    } catch (error) {
      if (!authorization)
        throw error;

      await authorization.assertAuthorized();
    }
  }

  private normalizeMessage(message: RawData | string, isBinary: boolean): WebSocketMessage {
    if (!isBinary) {
      const text = message.toString();

      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    } else {
      return Buffer.isBuffer(message)
        ? message
        : Buffer.from(message as ArrayBuffer);
    }
  }

  private resolveRoute(pathname?: string | null): string {
    const segments = (pathname ?? '')
      .split('/')
      .filter(segment => segment.length > 0);

    if (segments[0] === 'realtime' && segments[1] === 'translations') {
      return 'realtime/translations';
    }

    if (segments[0] === 'realtime' && segments[1] === 'transcriptions' && segments.length === 2)
      return 'realtime/transcriptions';

    return segments[0] ?? '/';
  }

  private async openDesktopInput(ws: WebSocket, req: IncomingMessage): Promise<void> {
    ws.pause();
    ws.on('error', () => ws.terminate());
    const deadline = setTimeout(() => ws.terminate(), 5000);
    try {
      const user = await this.authenticateWebSocketUser(req);
      const authority = this.webSocketAuthService.humanAuthority(req.headers.authorization, req.headers.cookie);
      if (this.draining || !authority || authority.userId !== user.userId || user.actorServiceUserId || user.actorApiKeyId ||
          authority.expiresAt <= Date.now() || ws.readyState !== WebSocket.OPEN) throw new Error('Inactive login');
      const count = this.inputConnections.get(user.userId) ?? 0;
      if (count >= 4) throw new Error('Desktop connection limit');
      this.inputConnections.set(user.userId, count + 1);
      ws.once('close', () => {
        const remaining = (this.inputConnections.get(user.userId) ?? 1) - 1;
        if (remaining) this.inputConnections.set(user.userId, remaining);
        else this.inputConnections.delete(user.userId);
      });
      serveDesktopInput(ws, this.inputService!(), { userId: user.userId, sessionId: authority.sessionId,
        authSessionVersion: authority.sessionVersion, accessExpiresAt: authority.expiresAt });
      ws.resume();
    } catch { ws.close(1008, 'Desktop input unavailable'); ws.resume(); }
    finally { clearTimeout(deadline); }
  }

  private async authenticateWebSocketUser(
    req: IncomingMessage,
  ): Promise<Extract<WebSocketAuthResult, { kind: 'user' }>> {
    const header = req.headers['authorization'];
    const cookieHeader = req.headers['cookie'];

    if (!header && !cookieHeader) {
      throw new Error('No Authorization header or auth cookie found');
    }

    const result = await this.webSocketAuthService.validateUserToken(header, cookieHeader);

    if (result.kind !== 'user') {
      throw new Error('Invalid WebSocket user token');
    }

    return result;
  }

  private async authenticateLocalAgentWebSocket(
    req: IncomingMessage,
    accessToken: string | undefined,
    sessionId: string | undefined,
    replacement?: string,
  ): Promise<Extract<WebSocketAuthResult, { kind: 'local_agent' }>> {
    const header = replacement ? 'Bearer ' + replacement : req.headers['authorization'];
    const cookieHeader = req.headers['cookie'];

    if (!header && !accessToken && !cookieHeader) {
      throw new Error('No Authorization header, access token query parameter, or auth cookie found');
    }

    if (!sessionId) {
      throw new Error('Missing local agent sessionId');
    }

    const auth = await this.webSocketAuthService.validateLocalAgentToken(header, accessToken, cookieHeader);

    if (auth.kind !== "local_agent" || auth.localAgentSessionId !== sessionId) {
      throw new Error('Local agent token does not match requested sessionId');
    }

    return auth;
  }
}
