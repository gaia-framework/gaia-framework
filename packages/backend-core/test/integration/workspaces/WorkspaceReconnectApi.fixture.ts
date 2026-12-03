import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { createConfigService } from '../../../src/config/config.js';
import { RedisClientManagerImpl } from '../../../src/infrastructure/cache/RedisClientManagerImpl.js';
import { RedisRoutedSocketInvocationRouter } from '../../../src/infrastructure/routing/RedisRoutedSocketInvocationRouter.js';
import { ToolInvocationCoordinator } from '../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';

// A model-free socket-owning process. It receives only disposable test Redis/port configuration.
if (process.env.RUN_REDIS_ROUTING_INTEGRATION !== '1' || !process.send) throw new Error('Integration fixture only');
const logger: LoggerService = { debug() {}, info() {}, warn() {}, error() {} };
const config = createConfigService({ nodeEnv: 'test', cache: { redis: { enabled: true,
  mode: 'standalone', url: process.env.TEST_REDIS_URL, password: '' } }, runtime: { routing: {
  ownershipTtlMs: 5_000, heartbeatIntervalMs: 1_000, streamRetentionMs: 10_000,
} } });
const redis = new RedisClientManagerImpl(logger, config);
await redis.connect();
const coordinator = new ToolInvocationCoordinator();
const router = new RedisRoutedSocketInvocationRouter('workspace-runner', coordinator, redis, {
  deploymentMode: 'distributed', processRole: 'api', instanceId: process.argv[2], distributed: true,
  hostsApi: true, hostsWorkers: false,
}, config, logger);
const server = createServer();
const sockets = new WebSocketServer({ server });
sockets.on('connection', socket => {
  void (async () => {
    await router.register('workspace', { connectionId: 'fixture', route: 'runner', userId: 'owner',
      send: message => socket.send(message), on: socket.on.bind(socket), close: (code, reason) => socket.close(code, reason) });
    socket.on('message', bytes => {
      const response = JSON.parse(bytes.toString());
      coordinator.settle(response.id, response.success, response.success ? response.payload : response.error, 'workspace-runner');
    });
    process.send?.({ kind: 'connected' });
  })().catch(() => socket.close(1011, 'Fixture connection failed'));
});
server.listen(Number(process.argv[3] ?? 0), '127.0.0.1', () => {
  process.send?.({ kind: 'ready', port: (server.address() as AddressInfo).port });
});
setTimeout(() => process.exit(1), 30_000).unref();
