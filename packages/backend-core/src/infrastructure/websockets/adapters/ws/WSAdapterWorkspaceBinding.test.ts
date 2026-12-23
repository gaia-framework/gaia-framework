import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Server, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WorkspaceRunAppServiceImpl } from '../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import type { WorkspaceRun } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { SocketWrapper } from '../../../../shared/types/SocketWrapper.js';
import { SocketAuthorizationError } from '../../../../shared/types/SocketAuthorizationError.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { LiveTranscriptionAppService } from '../../../../core/application/services/media/LiveTranscriptionAppService.js';
import type { WebSocketAuthService } from '../../services/auth/WebSocketAuthService.js';
import { WSAdapter } from './WSAdapter.js';
import { LocalSocketInvocationRouter } from '../../../routing/LocalSocketInvocationRouter.js';
import { ToolInvocationCoordinator } from '../../../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';

describe('WSAdapter credential-verified workspace binding', () => {
  let server: Server, adapter: WSAdapter, websocket: ReturnType<typeof fakeSocket>;
  let workspaces: sinon.SinonStubbedInstance<WorkspaceRunAppServiceImpl>;
  let run: WorkspaceRun;

  beforeEach(() => {
    server = new Server();
    websocket = fakeSocket();
    workspaces = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
    run = {
      id: 'workspace', userId: 'owner', parentRunId: 'run', generation: 3, durable: true, gui: true,
      status: 'running', runnerImage: 'fixed', runnerProvider: 'docker', createdAt: new Date()
    };
    workspaces.verifyRunTokenAndGetRun.callsFake(async () => run);
    const logger: LoggerService = { info() { }, debug() { }, warn() { }, error() { } };
    adapter = new WSAdapter(server, logger, {} as WebSocketAuthService, workspaces,
      sinon.createStubInstance(LiveTranscriptionAppService), sinon.createStubInstance(ConfigService));
  });

  afterEach(() => {
    websocket.emit('close', 1000, Buffer.alloc(0));
    for (const name of ['wss', 'transcriptionWss', 'liveWss']) (Reflect.get(adapter, name) as { close(): void }).close();
    server.close();
    sinon.restore();
  });

  it('captures verified generation/parent and revalidates the same frozen identity after the Run object changes', async () => {
    let connected!: (socket: SocketWrapper) => void;
    const received = new Promise<SocketWrapper>(resolve => { connected = resolve; });
    adapter.onConnection(socket => connected(socket));
    (Reflect.get(adapter, 'wss') as EventEmitter).emit('connection', websocket, request('3'), 'runner');
    const socket = await received;
    assert.equal(socket.workspaceGeneration, 3);
    assert.equal(socket.workspaceParentRunId, 'run');
    assert.equal(socket.runId, 'workspace');
    assert.equal(socket.userId, 'owner');
    assert.equal(socket.workspacePrivateGui, undefined);
    run.generation = 4;
    await assert.rejects(socket.assertAuthorized!(), SocketAuthorizationError);
    sinon.assert.calledTwice(workspaces.verifyRunTokenAndGetRun);
  });

  it('binds the ephemeral Docker socket to its single lifetime, independently of client generation headers', async () => {
    run.durable = false;
    run.generation = undefined;
    let connected!: (socket: SocketWrapper) => void;
    const received = new Promise<SocketWrapper>(resolve => { connected = resolve; });
    adapter.onConnection(socket => connected(socket));
    (Reflect.get(adapter, 'wss') as EventEmitter).emit('connection', websocket, request('99'), 'runner');
    const socket = await received;
    assert.equal(socket.workspaceGeneration, 1);
    assert.equal(socket.workspaceParentRunId, 'run');
    await socket.assertAuthorized!();
    run.durable = true;
    run.generation = 1;
    await assert.rejects(socket.assertAuthorized!(), SocketAuthorizationError);
  });

  it('refuses a generation header that differs from the credential-verified workspace record', async () => {
    const connected = sinon.spy();
    adapter.onConnection(connected);
    (Reflect.get(adapter, 'wss') as EventEmitter).emit('connection', websocket, request('99'), 'runner');
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.notCalled(connected);
    sinon.assert.calledWith(websocket.close, 1008);
  });

  it('registers the original starting GUI route before ready, then checks the same binding again', async () => {
    run.status = 'starting';
    run.runnerId = 'original-runner';
    run.conversationId = 'conversation';
    let launchCurrent = true;
    const exp = Math.floor(Date.now() / 1000) + 60;
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.returns('fixture-secret');
    type Args = ConstructorParameters<typeof WorkspaceRunAppServiceImpl>;
    const service = new WorkspaceRunAppServiceImpl(
      { findById: async () => ({ ...run }) } as unknown as Args[0],
      {
        verify: () => ({
          scope: 'runner', sub: run.id, ownerId: run.userId, generation: 3, protocol: 2,
          exp
        })
      } as unknown as Args[1], config,
      {} as Args[3], {} as Args[4],
      { verifyStartingGuiTransport: async () => launchCurrent, requirePrivateGuiAccess: async () => { } } as unknown as Args[5],
      undefined, undefined, undefined, {
      getRunState: async (id, userId) =>
        id === 'run' && userId === 'owner' ? { status: 'running', conversationId: 'conversation' } : null
    });
    Reflect.set(adapter, 'workspaceRunAppService', service);
    const router = new LocalSocketInvocationRouter(new ToolInvocationCoordinator(), 'workspace-runner');
    let bound!: SocketWrapper, registered = false;
    adapter.onConnection(async socket => {
      bound = socket;
      await router.register(run.id, socket);
      // Route visibility can race the lifecycle's running update, but ready has not settled yet.
      run.status = 'running';
      const beforeReady = websocket.send.callCount;
      await assert.rejects(router.invoke({
        targetId: run.id, action: 'execute', timeoutMs: 1000,
        workspaceExpectation: { workspaceId: run.id, userId: run.userId, parentRunId: run.parentRunId!, generation: 3 }
      }), SocketAuthorizationError);
      assert.equal(websocket.send.callCount, beforeReady);
      run.status = 'starting';
      registered = true;
    });
    let ready!: () => void;
    const received = new Promise<void>(resolve => { ready = resolve; });
    websocket.send.callsFake((raw: string, callback?: (error?: Error) => void) => {
      const frame = JSON.parse(raw);
      if (frame.type === 'workspace.gui.ready') {
        assert.equal(run.status, 'starting');
        assert.equal(frame.generation, 3);
        assert.equal(registered, true);
        ready();
      }
      callback?.();
    });
    const req = request('3');
    req.headers['x-gaia-workspace-capabilities'] += ',gui_delivery_v1';
    req.headers['x-gaia-gui-nonce'] = 'a'.repeat(43);
    (Reflect.get(adapter, 'wss') as EventEmitter).emit('connection', websocket, req, 'runner');
    await received;
    assert.equal(await router.isConnected(run.id), true);
    assert.equal(bound.workspacePrivateGui, true);
    await assert.rejects(bound.assertAuthorized!(), SocketAuthorizationError);
    await assert.rejects(service.verifyGuiRunnerCredential('original'));
    const sendsBefore = websocket.send.callCount;
    await assert.rejects(router.invoke({
      targetId: run.id, action: 'execute', payload: {}, timeoutMs: 1000,
      workspaceExpectation: { workspaceId: run.id, userId: run.userId, parentRunId: run.parentRunId!, generation: 3 }
    }), SocketAuthorizationError);
    assert.equal(websocket.send.callCount, sendsBefore);
    launchCurrent = false;
    await assert.rejects(service.verifyGuiRunnerTransportCredential('original'));
    launchCurrent = true;
    run.status = 'running';
    await bound.assertAuthorized!();
    assert.equal((await service.verifyGuiRunnerCredential('original')).run.status, 'running');
    run.parentRunId = 'replacement-parent';
    await assert.rejects(bound.assertAuthorized!(), SocketAuthorizationError);
  });
});

function request(generation: string): IncomingMessage {
  const request = new IncomingMessage(new Socket());
  request.url = '/runner?generation=99&ownerId=forged';
  request.headers = {
    authorization: 'Bearer synthetic-token',
    'x-gaia-workspace-protocol': '2', 'x-gaia-workspace-generation': generation,
    'x-gaia-workspace-capabilities': 'command_journal,async_exec,credential_renewal'
  };
  return request;
}

function fakeSocket() {
  return Object.assign(new EventEmitter(), {
    readyState: 1, bufferedAmount: 0, pause: sinon.stub(), resume: sinon.stub(),
    close: sinon.stub(), terminate: sinon.stub(), send: sinon.stub()
  });
}
