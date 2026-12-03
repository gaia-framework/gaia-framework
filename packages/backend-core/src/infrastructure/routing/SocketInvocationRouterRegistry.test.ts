import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { createConfigService } from '../../config/config.js';
import { ToolInvocationCoordinator } from '../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { RoutedSocketScope } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { SocketWrapper } from '../../shared/types/SocketWrapper.js';
import { SocketInvocationRouterRegistry } from './SocketInvocationRouterRegistry.js';

use(chaiAsPromised);

describe('SocketInvocationRouterRegistry', () => {
  afterEach(() => sinon.restore());

  function createRegistry() {
    const coordinator = new ToolInvocationCoordinator();
    const resolveRedis = sinon.stub().throws(new Error('Local routing must not resolve Redis or SQL'));
    const registry = new SocketInvocationRouterRegistry({
      config: createConfigService({ nodeEnv: 'test' }), coordinator: () => coordinator, redis: resolveRedis,
    });
    return { coordinator, resolveRedis, registry };
  }

  it('keeps all four local scopes separate without resolving distributed infrastructure', async () => {
    const { registry, coordinator, resolveRedis } = createRegistry();
    const scopes: RoutedSocketScope[] = ['connected-device', 'workspace-runner', 'workspace-machine', 'bot-delivery'];
    try {
      const pending = scopes.map(async scope => {
        const router = registry.get(scope);
        expect(registry.get(scope)).to.equal(router);
        const socket: SocketWrapper = { connectionId: scope, userId: 'owner', route: scope,
          send() {}, on() {}, close() {} };
        await router.register('same-target', socket);
        return router.invoke({ targetId: 'same-target', action: 'inspect', idempotencyKey: 'same-id', timeoutMs: 1000 });
      });
      await new Promise(resolve => setImmediate(resolve));
      for (const scope of [...scopes].reverse()) coordinator.settle('same-id', true, scope, scope);
      expect(await Promise.all(pending)).to.deep.equal(scopes);
      expect(resolveRedis.callCount).to.equal(0);
    } finally { await registry.stop(); }
  });

  it('drains only instantiated routers, including machine and bot routes, once', async () => {
    const { registry, resolveRedis } = createRegistry();
    const machine = registry.get('workspace-machine'), bot = registry.get('bot-delivery');
    const machineStop = sinon.stub(machine, 'stop').rejects(new Error('machine drain failed'));
    const botStop = sinon.spy(bot, 'stop');
    const stopping = registry.stop();
    expect(registry.stop()).to.equal(stopping);
    expect(() => registry.get('connected-device')).to.throw('draining');
    await expect(stopping).to.be.rejectedWith(AggregateError, 'Socket routing drain failed');
    expect(machineStop.callCount).to.equal(1);
    expect(botStop.callCount).to.equal(1);
    expect(resolveRedis.callCount).to.equal(0);
  });

  it('can stop an unused installation without constructing infrastructure', async () => {
    const { registry, resolveRedis } = createRegistry();
    await registry.stop();
    expect(resolveRedis.callCount).to.equal(0);
    expect(() => registry.get('workspace-machine')).to.throw('draining');
  });
});
