import { expect } from 'chai';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import type WebSocket from 'ws';
import { ConfigService } from '@gaia-framework/config';
import { BaseRealtimeProvider } from './BaseRealtimeProvider.js';
import { OpenAIRealtimeProvider } from '../../providers/openai/realtime/OpenAIRealtimeProvider.js';
import { AzureRealtimeProvider } from '../../providers/azure/realtime/AzureRealtimeProvider.js';
import { XAIRealtimeProvider } from '../../providers/xai/realtime/XAIRealtimeProvider.js';
import { xaiRealtimeModels } from '../../providers/xai/realtime/XAIRealtimeConfig.js';
import { ToolRegistry } from '../../../tools/registry/ToolRegistry.js';
import { OpenAIRealtimeEventHandlerRegistry } from '../../providers/openai/realtime/OpenAIRealtimeEventHandlerRegistry.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { OpenAIRealtimeConversationHistorySender } from '../../providers/openai/realtime/OpenAIRealtimeConversationHistorySender.js';

class PendingSocket extends EventEmitter {
  readonly send = sinon.stub();
  readonly close = sinon.stub();
}

for (const [name, Provider, readyEvent, voice] of [
  ['OpenAI', OpenAIRealtimeProvider, 'session.created', 'marin'],
  ['Azure', AzureRealtimeProvider, 'session.updated', 'marin'],
  ['xAI', XAIRealtimeProvider, 'session.updated', 'ara'],
] as const) {
  describe(`${name} asynchronous connection lifecycle`, () => {
    const sandbox = sinon.createSandbox();
    afterEach(() => sandbox.restore());

    function fixture() {
      // Mirrors the provider configuration tests: isolate transport lifecycle from media/DI setup.
      const provider = Object.create(Provider.prototype) as BaseRealtimeProvider;
      const registry = sandbox.createStubInstance(ToolRegistry);
      const events = sandbox.createStubInstance(OpenAIRealtimeEventHandlerRegistry);
      const history = sandbox.createStubInstance(OpenAIRealtimeConversationHistorySender);
      const config = sandbox.createStubInstance(ConfigService);
      registry.resolveForUser.resolves([]);
      registry.getSchemasForReferences.returns([]);
      history.send.returns([]);
      config.getString.returns('test-key');
      config.getOptional.withArgs('ai.llm.providers.azure.endpoints.realtimeWss').returns({
        endpoint: 'wss://example.openai.azure.com/openai/realtime', endpointKey: 'test-key',
      });
      const sockets: PendingSocket[] = [];
      const createSocket = sandbox.stub().callsFake(() => {
        const socket = new PendingSocket();
        sockets.push(socket);

        return socket as unknown as WebSocket;
      });
      const dispatch = sandbox.stub().resolves();
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const map = new Map<string, WebSocket>();
      Reflect.set(provider, 'id', name.toLowerCase());
      Reflect.set(provider, 'DEFAULT_MODEL', xaiRealtimeModels[0].id);
      Reflect.set(provider, 'DEFAULT_VOICE', voice);
      Reflect.set(provider, 'pendingConnections', new Map());
      Reflect.set(provider, 'wsMap', map);
      Reflect.set(provider, 'toolRegistry', registry);
      Reflect.set(provider, 'eventHandlerRegistry', events);
      Reflect.set(provider, 'conversationHistorySender', history);
      Reflect.set(provider, 'connectionContextService', { getUserId: () => 'owner', getConversationId: () => undefined });
      Reflect.set(provider, 'loggerService', logger);
      Reflect.set(provider, 'configService', config);
      Reflect.set(provider, 'promptTemplates', { defaultSystemMessage: 'Test instructions' });
      Reflect.set(provider, 'createWebSocket', createSocket);
      if (name === 'Azure') {
        // After configuration the shared message handler parses frames and sanitizes malformed payloads.
        Reflect.set(provider, 'eventDispatcher', { dispatch });
        Reflect.set(provider, 'emitError', sandbox.stub());
      } else {
        Reflect.set(provider, 'handleIncomingMessage', dispatch);
      }

      return { provider, registry, events, history, createSocket, dispatch, sockets, map, logger };
    }

    function ready(socket: PendingSocket) {
      socket.emit('open');
      if (name === 'Azure') {
        socket.emit('message', Buffer.from(JSON.stringify({
          type: 'session.created', session: { model: 'gpt-realtime-2.1' },
        })));
      }
      socket.emit('message', Buffer.from(JSON.stringify({ type: readyEvent })));
    }

    it('deduplicates concurrent opens while user authorization is pending', async () => {
      const f = fixture();
      let authorize!: () => void;
      f.registry.resolveForUser.callsFake(() => new Promise(resolve => { authorize = () => resolve([]); }));
      const first = f.provider.openConnectionIfNotExists('connection');
      const second = f.provider.openConnectionIfNotExists('connection');

      expect(second).to.equal(first);

      await tick();

      sinon.assert.calledOnce(f.registry.resolveForUser);
      sinon.assert.notCalled(f.createSocket);
      authorize();

      await tick();

      ready(f.sockets[0]);

      expect(await first).to.equal(await second);

      sinon.assert.calledOnce(f.createSocket);
      sinon.assert.calledOnce(f.history.send);
    });

    it('cancels pending authorization without creating a late socket', async () => {
      const f = fixture();
      let authorize!: () => void;
      f.registry.resolveForUser.callsFake(() => new Promise(resolve => { authorize = () => resolve([]); }));
      const connection = f.provider.openConnectionIfNotExists('connection').catch(error => error);

      await tick();

      f.provider.closeConnection('connection');

      expect(await connection).to.be.instanceOf(Error);

      authorize();

      await tick();

      sinon.assert.notCalled(f.createSocket);
      expect(f.map.size).to.equal(0);
    });

    it('closes a pending socket and ignores its late events after reopening the same ID', async () => {
      const f = fixture();
      const first = f.provider.openConnectionIfNotExists('connection').catch(error => error);

      await tick();

      const oldSocket = f.sockets[0];
      f.provider.closeConnection('connection');

      expect(await first).to.be.instanceOf(Error);

      sinon.assert.calledOnce(oldSocket.close);
      const replacement = f.provider.openConnectionIfNotExists('connection');

      await tick();

      const newSocket = f.sockets[1];
      f.events.clearConnection.resetHistory();
      ready(oldSocket);
      oldSocket.emit('close', 1000, Buffer.alloc(0));
      oldSocket.emit('error', new Error('stale socket'));

      sinon.assert.notCalled(oldSocket.send);
      sinon.assert.notCalled(f.dispatch);
      sinon.assert.notCalled(f.history.send);
      sinon.assert.notCalled(f.events.clearConnection);
      expect(f.map.get('connection')).to.equal(newSocket);
      ready(newSocket);

      expect(await replacement).to.equal(newSocket);
      expect(await f.provider.openConnectionIfNotExists('connection')).to.equal(newSocket);

      sinon.assert.calledTwice(f.createSocket);
    });

    it('keeps a reopened ready connection when the former socket closes late', async () => {
      const f = fixture();
      const first = f.provider.openConnectionIfNotExists('connection');

      await tick();

      ready(f.sockets[0]);

      await first;

      f.provider.closeConnection('connection');
      const replacement = f.provider.openConnectionIfNotExists('connection');

      await tick();

      ready(f.sockets[1]);

      await replacement;

      f.events.clearConnection.resetHistory();
      f.sockets[0].emit('close', 1000, Buffer.alloc(0));

      expect(f.map.get('connection')).to.equal(f.sockets[1]);
      sinon.assert.notCalled(f.events.clearConnection);
    });

    it('releases failed authorization so a later open can retry', async () => {
      const f = fixture();
      f.registry.resolveForUser.onFirstCall().rejects(new Error('authorization unavailable'));

      expect(await f.provider.openConnectionIfNotExists('connection').catch(error => error)).to.be.instanceOf(Error);

      const replacement = f.provider.openConnectionIfNotExists('connection');

      await tick();

      ready(f.sockets[0]);

      await replacement;

      sinon.assert.calledTwice(f.registry.resolveForUser);
      sinon.assert.calledOnce(f.createSocket);
    });

    it('keeps outbound text and malformed provider content out of logs', async () => {
      const f = fixture();
      const sentinel = 'PRIVATE_GOOGLE_CONTENT_724';
      const connection = f.provider.openConnectionIfNotExists('connection');

      await tick();

      ready(f.sockets[0]);

      await connection;
      await f.provider.sendText(sentinel, 'connection');

      f.sockets[0].emit('message', Buffer.from(`{"secret":${sentinel}`));

      await tick();

      const logArguments = [f.logger.debug, f.logger.info, f.logger.warn, f.logger.error]
        .flatMap(stub => stub.getCalls().map(call => call.args));

      expect(JSON.stringify(logArguments)).not.to.include(sentinel);
      expect(JSON.stringify(logArguments)).to.include('SyntaxError');
    });
  });
}

function tick(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}
