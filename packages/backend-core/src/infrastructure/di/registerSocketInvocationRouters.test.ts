import 'reflect-metadata';
import { expect } from 'chai';
import { Container } from 'inversify';
import { createConfigService } from '../../config/config.js';
import CoreTypes from '../../core/infrastructure/di/types.js';
import { ToolInvocationCoordinator } from '../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { SharedTypes } from '../../shared/di/types.js';
import type { RoutedSocketInvocationRouter } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { SocketInvocationRouterRegistry } from '../routing/SocketInvocationRouterRegistry.js';
import { registerSocketInvocationRouters } from './registerSocketInvocationRouters.js';
import { RootTypes } from './types.js';

describe('registerSocketInvocationRouters', () => {
  it('resolves independent local machine and legacy routes without SQL or Redis bindings', async () => {
    const container = new Container();
    container.bind(CoreTypes.ToolInvocationCoordinator).toConstantValue(new ToolInvocationCoordinator());
    registerSocketInvocationRouters(container, createConfigService({ nodeEnv: 'test' }));
    const keys = [SharedTypes.ConnectedDeviceCommandRouter, SharedTypes.WorkspaceRunnerInvocationRouter,
      SharedTypes.WorkspaceMachineInvocationRouter, SharedTypes.BotDeliveryInvocationRouter];
    const routers = keys.map(key => container.get<RoutedSocketInvocationRouter>(key));
    expect(new Set(routers).size).to.equal(4);
    for (const [index, key] of keys.entries()) expect(container.get(key)).to.equal(routers[index]);
    expect(container.isBound(SharedTypes.MachineWebSocketUpgradeEndpoint)).to.equal(false);
    await container.get<SocketInvocationRouterRegistry>(RootTypes.SocketInvocationRouterRegistry).stop();
  });
});
