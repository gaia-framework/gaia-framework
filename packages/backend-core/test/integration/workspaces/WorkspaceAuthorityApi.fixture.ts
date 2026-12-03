import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import createKnex from 'knex';
import express from 'express';
import { createConfigService } from '../../../src/config/config.js';
import { ToolInvocationCoordinator } from '../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { RedisClientManagerImpl } from '../../../src/infrastructure/cache/RedisClientManagerImpl.js';
import { RedisRoutedSocketInvocationRouter } from '../../../src/infrastructure/routing/RedisRoutedSocketInvocationRouter.js';
import { WSAdapter } from '../../../src/infrastructure/websockets/adapters/ws/WSAdapter.js';
import type { WebSocketAuthService } from '../../../src/infrastructure/websockets/services/auth/WebSocketAuthService.js';
import { WebsocketRunnerAgentCommand } from '../../../src/infrastructure/websockets/commands/runner/WebsocketRunnerAgentCommand.js';
import type { WebSocketHandlerContext } from '../../../src/infrastructure/websockets/base/contexts/WebsocketHandlerContext.js';
import type { LiveTranscriptionAppService } from '../../../src/core/application/services/media/LiveTranscriptionAppService.js';
import { JwtServiceImpl } from '../../../src/modules/auth/infrastructure/services/JwtServiceImpl.js';
import { WorkspaceRunAppServiceImpl } from '../../../src/modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { DurableWorkspaceService } from '../../../src/modules/workspaces/application/services/DurableWorkspaceService.js';
import { KnexWorkspaceRunDao } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexWorkspaceRunDao.js';
import { KnexDurableWorkspaceRepository } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexDurableWorkspaceRepository.js';
import { WorkspaceRunRepositoryImpl } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import type { WorkspaceRunnerProviderService } from '../../../src/modules/workspaces/domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { WorkspaceGuiCredentialCache } from '../../../src/shared/application/services/workspaces/desktop/WorkspaceGuiCredentialCache.js';
import type { RunLifecycleLookup } from '../../../src/shared/application/services/runs/RunLifecycleLookup.js';
import { WorkspaceLifecycleController } from '../../../src/modules/workspaces/infrastructure/api/WorkspaceLifecycleController.js';

// Source-only, model-free loopback fixture. It never loads a backend environment or provider.
assert(process.send && process.env.RUN_REDIS_ROUTING_INTEGRATION === '1', 'Isolated fixture opt-in required');
assert(process.env.WORKSPACE_AUTHORITY_DB && process.env.WORKSPACE_AUTHORITY_SECRET);
const lifetime = Number(process.env.WORKSPACE_AUTHORITY_LIFETIME_MS ?? 60_000);
assert(Number.isSafeInteger(lifetime) && lifetime > 0 && lifetime <= 24 * 60 * 60_000);
const logger: LoggerService = { debug() {}, info() {}, warn() {}, error(message, fields) {
  if (message === '[SocketRouting] Owner delivery failed') process.send?.({ kind: 'delivery-failure', fields });
} };
const config = createConfigService({ nodeEnv: 'test', cache: { redis: { enabled: true, mode: 'standalone',
  url: process.env.TEST_REDIS_URL, password: '' } }, 'workspace-executor': {
  jwtSecret: process.env.WORKSPACE_AUTHORITY_SECRET,
  durable: { accessTokenSeconds: Number(process.env.WORKSPACE_AUTHORITY_TOKEN_SECONDS ?? 3600) },
}, runtime: { routing: { ownershipTtlMs: 5_000, heartbeatIntervalMs: 1_000, streamRetentionMs: 10_000 } } });
const database = createKnex({ client: 'better-sqlite3', connection: { filename: process.env.WORKSPACE_AUTHORITY_DB },
  useNullAsDefault: true, pool: { min: 1, max: 1, afterCreate(connection: { pragma(sql: string): unknown }, done: (error: Error | null, connection: unknown) => void) {
    // An exclusive lock deterministically reproduces the real authority DAO's immediate SQLITE_BUSY path.
    connection.pragma('busy_timeout = 0'); done(null, connection);
  } } });
const runs = new WorkspaceRunRepositoryImpl(new KnexWorkspaceRunDao(database, new KnexMediaReferenceRecorder()));
const jwt = new JwtServiceImpl();
const provider = {} as WorkspaceRunnerProviderService; // No compute lifecycle is invoked by this socket-only fixture.
const durable = new DurableWorkspaceService(runs, new KnexDurableWorkspaceRepository(database, runs), provider,
  config, jwt, {} as RunLifecycleLookup);
const workspaces = new WorkspaceRunAppServiceImpl(runs, jwt, config, {} as WorkspaceGuiCredentialCache, provider, durable);
const renewal = new WorkspaceLifecycleController(workspaces);
const app = express();
app.use(express.json({ limit: '1kb' }));
app.post('/workspaces/runs/:runId/credentials/renew', (req, res) => {
  res.once('finish', () => { if (res.statusCode === 200) process.send?.({ kind: 'renewed', at: Date.now() }); });
  void renewal.renew(req, res);
});
const server = createServer(app);
const redis = new RedisClientManagerImpl(logger, config);
await redis.connect();
const coordinator = new ToolInvocationCoordinator();
const router = new RedisRoutedSocketInvocationRouter('workspace-runner', coordinator, redis, {
  deploymentMode: 'distributed', processRole: 'api', instanceId: process.argv[2], distributed: true, hostsApi: true, hostsWorkers: false,
}, config, logger);
const adapter = new WSAdapter(server, logger, {} as WebSocketAuthService, workspaces, {} as LiveTranscriptionAppService, config);
const responses = new WebsocketRunnerAgentCommand(coordinator, workspaces);
adapter.onConnection(async socket => {
  await router.register('workspace', socket);
  process.send?.({ kind: 'connected' });
});
adapter.onClose(socket => router.unregister('workspace', socket).then(() => undefined));
let dropReply = false;
adapter.onMessage(async message => {
  if (dropReply) { dropReply = false; process.send?.({ kind: 'reply-dropped' }); return; }
  await responses.execute({ message: { data: message } } as WebSocketHandlerContext);
});
adapter.setup();
server.listen(Number(process.argv[3] ?? 0), '127.0.0.1', () => process.send?.({ kind: 'ready', port: (server.address() as AddressInfo).port }));
process.on('message', message => {
  if (message === 'drop-next-reply') { dropReply = true; process.send?.({ kind: 'drop-armed' }); }
});
process.once('disconnect', () => process.exit(2));
setTimeout(() => process.exit(1), lifetime).unref();
