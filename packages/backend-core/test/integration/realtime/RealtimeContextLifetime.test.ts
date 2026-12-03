import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setImmediate as nextTurn } from 'node:timers/promises';
import WebSocket from 'ws';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WSAdapter } from '../../../src/infrastructure/websockets/adapters/ws/WSAdapter.js';
import { WebSocketAuthService } from '../../../src/infrastructure/websockets/services/auth/WebSocketAuthService.js';
import { WebSocketMediator } from '../../../src/infrastructure/websockets/mediators/WebsocketMediator.js';
import { WebSocketMessageRouter } from '../../../src/infrastructure/websockets/routing/WebSocketMessageRouter.js';
import { WebsocketRealtimeCommand } from '../../../src/infrastructure/websockets/commands/realtime/WebsocketRealtimeCommand.js';
import { WebSocketConnectionContextStore } from '../../../src/infrastructure/websockets/store/WebSocketConnectionContextStore.js';
import { ConversationContextGuard } from '../../../src/core/application/services/projects/ConversationContextGuard.js';
import { KnexConversationContextLeaseRepository } from '../../../src/core/infrastructure/persistence/repositories/projects/KnexConversationContextLeaseRepository.js';
import { ConversationAppServiceImpl } from '../../../src/core/application/services/conversations/ConversationAppServiceImpl.js';
import { SpeechAppServiceImpl } from '../../../src/core/application/services/media/SpeechAppServiceImpl.js';
import { SpeechServiceImpl } from '../../../src/core/domain/services/media/SpeechServiceImpl.js';
import type { RealtimeConversationContextService } from '../../../src/core/application/services/realtime/RealtimeConversationContextService.js';
import { SpeechAudioInspectorImpl } from '../../../src/core/infrastructure/ai/speech/tts/SpeechAudioInspectorImpl.js';
import { LiveTranscriptionAppService } from '../../../src/core/application/services/media/LiveTranscriptionAppService.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { OpenAIRealtimeProvider } from '../../../src/core/infrastructure/ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js';
import type { WorkspaceRunAppService } from '../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { SocketWrapper } from '../../../src/shared/types/SocketWrapper.js';

/** Real loopback transport and application pipeline; controlled identity, storage and provider ports. */
describe('Realtime context lifetime over WebSocket', function () {
  this.timeout(10000);

  async function fixture() {
    const sandbox = sinon.createSandbox();
    const server = createServer();
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const auth = sandbox.createStubInstance(WebSocketAuthService);
    auth.validateUserToken.resolves({ kind: 'user', userId: 'owner' });
    const leases = sandbox.createStubInstance(KnexConversationContextLeaseRepository);
    leases.acquire.resolves();
    leases.renew.resolves(true);
    let markReleased!: () => void;
    const released = new Promise<void>(resolve => { markReleased = resolve; });
    leases.release.callsFake(async () => { markReleased(); });
    const provider = sandbox.createStubInstance(OpenAIRealtimeProvider);
    Object.defineProperty(provider, 'id', { value: 'openai' });
    const speech = sandbox.createStubInstance(SpeechServiceImpl);
    speech.openConnectionToProvider.resolves();
    const context = { prepareContext: sandbox.stub<Parameters<RealtimeConversationContextService['prepareContext']>, ReturnType<RealtimeConversationContextService['prepareContext']>>() };
    const hydrated = { instructions: 'project instructions', conversationHistory: [], timelineReplay: { items: [] } };
    context.prepareContext.resolves(hydrated);
    const store = new WebSocketConnectionContextStore();
    const command = new WebsocketRealtimeCommand(new SpeechAppServiceImpl(logger, speech, context, new SpeechAudioInspectorImpl()), logger, store);
    const router = sandbox.createStubInstance(WebSocketMessageRouter);
    router.routeMessage.callsFake(input => command.execute(input));
    const mediator = new WebSocketMediator(logger, [provider], [], router,
      sandbox.createStubInstance(ConversationAppServiceImpl), store, undefined, new ConversationContextGuard(leases));
    const adapter = new WSAdapter(server, logger, auth, {} as WorkspaceRunAppService,
      sandbox.createStubInstance(LiveTranscriptionAppService), sandbox.createStubInstance(ConfigService));
    let socket!: SocketWrapper;
    adapter.onConnection(async value => { socket = value; await mediator.storeSocketConnection(value); });
    adapter.onMessage((message, value) => mediator.receiveMessageFromClient(message, value));
    adapter.onClose(value => mediator.closeConnection(value.connectionId, value.platform));
    adapter.setup();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/realtime?platform=openai&conversationId=chat`, { headers: { Authorization: 'Bearer synthetic-fixture' } });
    await once(client, 'open');

    return {
      leases, provider, speech, context, hydrated, store, client, released, socket: () => socket,
      async close() {
        client.terminate();
        await adapter.disconnect();
        await new Promise<void>(resolve => server.close(() => resolve()));
        sandbox.restore();
      },
    };
  }

  it('acknowledges ordinary configuration and releases context on peer close', async () => {
    const f = await fixture();
    try {
      const response = once(f.client, 'message');
      f.client.send(JSON.stringify({ type: 'realtime.configure', payload: { useAudio: true } }));
      const [message] = await response;
      assert.equal(JSON.parse(String(message)).type, 'realtime.configured');
      sinon.assert.calledOnce(f.speech.openConnectionToProvider);
      const closed = once(f.client, 'close');
      f.client.close();
      await closed;
      await f.released;
      assert.equal(f.socket().abortSignal?.aborted, true);
      assert.equal(f.store.get(f.socket().connectionId), undefined);
      sinon.assert.calledOnce(f.leases.release);
    } finally {
      await f.close();
    }
  });

  it('cancels delayed hydration before releasing a lost lease and never opens stale provider context', async () => {
    const f = await fixture();
    let hydrate!: (value: typeof f.hydrated) => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    f.context.prepareContext.callsFake(() => {
      markStarted();
      return new Promise(resolve => { hydrate = resolve; });
    });
    f.leases.renew.resolves(false);
    const responses: string[] = [];
    f.client.on('message', message => responses.push(String(message)));
    try {
      const closed = once(f.client, 'close');
      f.client.send(JSON.stringify({ type: 'realtime.configure', payload: {} }));
      await started;
      f.client.send(Buffer.from([1, 2, 3]));
      const [code] = await closed;
      assert.equal(code, 1011);
      hydrate(f.hydrated);
      await nextTurn();

      assert.equal(f.socket().abortSignal?.aborted, true);
      assert.equal(f.store.get(f.socket().connectionId), undefined);
      sinon.assert.notCalled(f.speech.openConnectionToProvider);
      sinon.assert.notCalled(f.speech.processRealtimeSpeechData);
      sinon.assert.calledOnce(f.leases.release);
      assert.equal(responses.some(message => message.includes('realtime.configured')), false);
    } finally {
      await f.close();
    }
  });
});
