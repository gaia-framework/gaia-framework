import 'reflect-metadata';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import createKnex from 'knex';
import { createConfigService } from '../../../src/config/config.js';
import { JwtServiceImpl } from '../../../src/modules/auth/infrastructure/services/JwtServiceImpl.js';
import { RedisClientManagerImpl } from '../../../src/infrastructure/cache/RedisClientManagerImpl.js';
import { RedisRoutedSocketInvocationRouter } from '../../../src/infrastructure/routing/RedisRoutedSocketInvocationRouter.js';
import { ToolInvocationCoordinator } from '../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';

export interface AuthorityFixtureEvent { kind: string; at?: number; port?: number; fields?: unknown }

export async function startWorkspaceAuthorityHarness(redisUrl: string, lifetimeMs: number, tokenSeconds = 3600,
  coldStartTimeoutMs = 20_000) {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-workspace-authority-'));
  const databaseFile = path.join(directory, 'authority.sqlite');
  const database = createKnex({ client: 'better-sqlite3', connection: { filename: databaseFile },
    useNullAsDefault: true, pool: { min: 1, max: 1 } });
  const refresh = randomBytes(32).toString('hex');
  const secret = randomBytes(32).toString('hex');
  await database.schema.createTable('workspace_runs', table => {
    table.string('id').primary(); table.string('userId'); table.string('status');
    table.string('runnerImage'); table.string('runnerProvider'); table.timestamp('createdAt');
    table.boolean('durable'); table.integer('generation'); table.string('renewalTokenHash');
    table.boolean('gui');
  });
  await database('workspace_runs').insert({ id: 'workspace', userId: 'owner', status: 'running',
    runnerImage: 'offline-source', runnerProvider: 'docker', createdAt: new Date(), durable: true, generation: 1,
    renewalTokenHash: createHash('sha256').update(refresh).digest('hex'), gui: false });
  const logger: LoggerService = { debug() {}, info() {}, warn() {}, error() {} };
  const config = createConfigService({ nodeEnv: 'test', cache: { redis: { enabled: true, mode: 'standalone', url: redisUrl, password: '' } },
    runtime: { routing: { ownershipTtlMs: 5_000, heartbeatIntervalMs: 1_000, streamRetentionMs: 10_000 } } });
  const redis = new RedisClientManagerImpl(logger, config);
  await redis.connect();
  const caller = new RedisRoutedSocketInvocationRouter('workspace-runner', new ToolInvocationCoordinator(), redis, {
    instanceId: `authority-caller-${randomBytes(8).toString('hex')}`, processRole: 'worker', deploymentMode: 'distributed',
    hostsApi: false, hostsWorkers: true, distributed: true,
  }, config, logger);
  const events: AuthorityFixtureEvent[] = [];
  const children: ChildProcess[] = [];
  let current: ChildProcess | undefined;
  let port = 0;
  let generation = 0;
  let pendingUnlock: Promise<unknown> | undefined;
  async function waitFor(kind: string, from = 0, deadline = Date.now() + 20_000): Promise<AuthorityFixtureEvent> {
    for (;;) {
      const event = events.slice(from).find(item => item.kind === kind);
      if (event) return event;
      assert(current?.exitCode === null && current?.signalCode === null, `Socket API exited before ${kind}`);
      assert(Date.now() < deadline, `Socket API did not report ${kind}`);
      await delay(10);
    }
  }
  async function kill(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
  }
  async function startApi(downtimeMs = 0) {
    const deadline = Date.now() + coldStartTimeoutMs;
    if (current) await kill(current);
    const from = events.length;
    events.push({ kind: 'api-launch', at: Date.now() });
    if (downtimeMs) await delay(downtimeMs);
    current = fork(new URL('./WorkspaceAuthorityApi.fixture.ts', import.meta.url), [`authority-api-${++generation}`, String(port)], {
      execArgv: ['--import', 'tsx'], windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
        RUN_REDIS_ROUTING_INTEGRATION: '1', TEST_REDIS_URL: redisUrl, WORKSPACE_AUTHORITY_DB: databaseFile,
        WORKSPACE_AUTHORITY_SECRET: secret, WORKSPACE_AUTHORITY_LIFETIME_MS: String(lifetimeMs + 60_000),
        WORKSPACE_AUTHORITY_TOKEN_SECONDS: String(tokenSeconds) },
    });
    children.push(current);
    // Drain pipes without logging credentials, HTTP bodies or database queries.
    current.stdout?.resume(); current.stderr?.resume();
    current.on('message', event => events.push({ at: Date.now(), ...event as AuthorityFixtureEvent }));
    port = (await waitFor('ready', from, deadline)).port!;
    return { from, deadline };
  }
  // Backend-only Docker discovery must not eagerly load executor application sources.
  const [{ CommandJournal }, { WorkspaceCommandDispatcher }, { RunnerConnection }, { ActionExecutorCore, execCommand }] = await Promise.all([
    import('../../../../../apps/workspace-executor/src/runtime/CommandJournal.js'),
    import('../../../../../apps/workspace-executor/src/runtime/WorkspaceCommandDispatcher.js'),
    import('../../../../../apps/workspace-executor/src/runtime/RunnerConnection.js'),
    import('@gaia-framework/action-executor-core'),
  ]);
  const journal = new CommandJournal(path.join(directory, 'commands'));
  const core = new ActionExecutorCore(); core.registerAction('exec', execCommand);
  const dispatcher = new WorkspaceCommandDispatcher(core, { rootDir: directory }, journal);
  const jwt = new JwtServiceImpl();
  const token = jwt.sign({ scope: 'runner', ownerId: 'owner', generation: 1, protocol: 2 }, secret,
    { algorithm: 'HS256', subject: 'workspace', audience: 'gaia-runner-ws', issuer: 'gaia-backend', expiresIn: tokenSeconds });
  const expiresAt = new Date(Date.now() + tokenSeconds * 1000).toISOString();
  let connection: InstanceType<typeof RunnerConnection> | undefined;
  try {
    const initial = await startApi();
    connection = new RunnerConnection({ websocketUrl: `ws://127.0.0.1:${port}/runner`, httpUrl: `http://127.0.0.1:${port}`,
      runId: 'workspace', generation: 1, token, refreshToken: refresh, expiresAt,
      environment: { rootDir: directory }, execute: request => dispatcher.execute(request) });
    connection.start();
    await waitFor('connected', initial.from, initial.deadline);
    await writeFile(path.join(directory, 'append.cjs'), "require('node:fs').appendFileSync('effects.txt', process.argv[2]+'\\n'); console.log('done');");
  } catch (error) {
    connection?.stop(); await Promise.all(children.map(kill)); await caller.stop(); await redis.disconnect(); await database.destroy();
    throw error;
  }
  return {
    caller, journal, events, directory,
    async restart(downtimeMs = 0) {
      const { from, deadline } = await startApi(downtimeMs);
      await waitFor('connected', from, deadline);
    },
    async dropNextReply() { const from = events.length; current!.send('drop-next-reply'); await waitFor('drop-armed', from); },
    async lockAuthority(milliseconds: number) {
      assert(!pendingUnlock, 'Only one owned authority lock may be active');
      await database.raw('BEGIN EXCLUSIVE');
      pendingUnlock = delay(milliseconds).then(() => database.raw('COMMIT')).finally(() => { pendingUnlock = undefined; });
      void pendingUnlock.catch(() => undefined);
      return { released: pendingUnlock };
    },
    async effectLines() { return (await readFile(path.join(directory, 'effects.txt'), 'utf8')).trim().split('\n'); },
    async authority() { return database('workspace_runs').where({ id: 'workspace' }).first('id', 'status', 'generation'); },
    async stop() { connection!.stop(); dispatcher.abortAll(); await Promise.all(children.map(kill)); await caller.stop(); await redis.disconnect(); await pendingUnlock; await database.destroy(); },
  };
}
