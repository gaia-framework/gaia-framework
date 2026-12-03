import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import createKnex from 'knex';
import { Queue, QueueEvents } from 'bullmq';
import { fixtureEnvironment } from './support/runtime/WebBackendFixture.ts';
import { rehearseLegacyAllocatorCutover } from './support/distributed/LegacyAllocatorCutover.ts';
import { KnexWebRetrievalRepository } from '../../../build/src/core/infrastructure/persistence/repositories/web/KnexWebRetrievalRepository.js';

assert.equal(process.env.GAIA_WEB_DISTRIBUTED_ACCEPTANCE, '1', 'Explicit disposable distributed opt-in required');
const docker = promisify(execFile);
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-web-distributed-'));
const nonce = randomBytes(8).toString('hex');
const containers = [`gaia-web-pg-${nonce}`, `gaia-web-redis-${nonce}`];
const children: ChildProcess[] = [];
const dispatches: string[] = [];
const responses: string[] = [];
const dispatchWorkers = new Map<string, ChildProcess>();
const stalledJobs = new Set<string>();
const recoverySources = new Set<string>();
const childLogs = new Map<ChildProcess, string>();
const outageOnly = process.env.GAIA_WEB_DISTRIBUTED_SCENARIO === 'outage';
const redisStateLoss = process.env.GAIA_WEB_DISTRIBUTED_REDIS_PERSISTENCE === 'none';
const retainFixture = process.env.GAIA_WEB_DISTRIBUTED_RETAIN === '1';
const database = `gaia_web_${nonce}`;
const password = randomBytes(32).toString('hex');
let db: ReturnType<typeof createKnex> | undefined;
let queue: Queue | undefined;
let queueEvents: QueueEvents | undefined;
let recoveryQueue: Queue | undefined;
let redisConnectionErrors = 0;
let cookie = '';
let csrf = '';
let base = '';
let buildFingerprint: Awaited<ReturnType<typeof captureBuildFingerprint>>;
let allocatorCutover: Awaited<ReturnType<typeof rehearseLegacyAllocatorCutover>> | undefined;

try {
  buildFingerprint = await captureBuildFingerprint();
  const env = await prepareFixture();

  if (process.env.GAIA_WEB_DISTRIBUTED_CUTOVER === '1') {
    allocatorCutover = await rehearseLegacyAllocatorCutover(db!, env.REDIS_URL, nonce);
    console.log('Distributed qualification: legacy producer admission, drain and SQL migration passed');
  }

  const api = await start('api', env);
  let worker = await start('worker', env);

  await authenticate(env);
  queue = new Queue('run-jobs', {
    connection: { host: '127.0.0.1', port: Number(new URL(env.REDIS_URL).port) },
    prefix: 'bull:{run-jobs}',
  });
  recoveryQueue = new Queue('run-jobs-recovery', {
    connection: { host: '127.0.0.1', port: Number(new URL(env.REDIS_URL).port) },
    prefix: 'bull:{run-jobs-recovery}',
  });
  queueEvents = new QueueEvents('run-jobs', {
    connection: { host: '127.0.0.1', port: Number(new URL(env.REDIS_URL).port) },
    prefix: 'bull:{run-jobs}',
  });
  queueEvents.on('stalled', ({ jobId }) => stalledJobs.add(jobId));
  const recordRedisError = () => { redisConnectionErrors += 1; };

  queue.on('error', recordRedisError);
  recoveryQueue.on('error', recordRedisError);
  queueEvents.on('error', recordRedisError);
  await queueEvents.waitUntilReady();

  if (!outageOnly) {
    await qualifyAcceptedDuplicate();
    console.log('Distributed qualification: accepted duplicate passed');
    worker = await qualifyWorkerLoss(worker, env);
    console.log('Distributed qualification: automatic startup and stalled recovery passed');
    worker = await qualifyIntervalRecovery(worker, env);
    console.log('Distributed qualification: automatic interval recovery passed');
  }

  await qualifyRedisOutage(api, worker);
  console.log('Distributed qualification: owned Redis outage recovery passed');
  await qualifyDurableSequenceAllocation();
  await qualifyExistingSequenceMigration();

  if (!outageOnly) await qualifyCancellation(worker);

  assert(api.exitCode === null);
  await saveReceipt('passed');
  console.log(`Zero-paid distributed web ${outageOnly ? 'outage diagnostic' : 'acceptance'} passed.`);
} catch (error) {
  await saveReceipt('failed', error).catch(receiptError => console.error('Could not save distributed failure receipt', receiptError));

  for (const logs of childLogs.values()) console.error(`Sanitized candidate diagnostic tail:\n${logs}`);

  throw error;
} finally {
  await Promise.all(children.map(stopChild));
  await queueEvents?.close();
  await queue?.close();
  await recoveryQueue?.close();
  await db?.destroy();

  for (const container of containers) {
    assert(/^gaia-web-(pg|redis)-[a-f0-9]{16}$/.test(container));
    await docker('docker', retainFixture ? ['stop', '--time', '1', container] : ['rm', '-f', '-v', container], { windowsHide: true }).catch(() => undefined);
  }

  const owned = resolve(directory);

  assert.equal(dirname(owned), resolve(tmpdir()));
  assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-web-distributed-'));

  if (!retainFixture) await rm(owned, { recursive: true, force: true });
}

async function readRuntimeEvidence(available: boolean) {
  if (!available) return { runs: [], captures: [] };

  return { runs: await db!('runs').select('id', 'status', 'errorCode'),
    captures: await db!('web_captures').count('* as count') };
}

async function saveReceipt(status: 'passed' | 'failed', error?: unknown): Promise<void> {
  const output = join(root, 'artifacts/web-distributed');

  await mkdir(output, { recursive: true });

  const images = await Promise.all(containers.map(container =>
    docker('docker', ['inspect', '--format', '{{.Image}}', container], { windowsHide: true })));
  const version = await db!.raw('SHOW server_version');

  assert(String(version.rows[0].server_version).startsWith('18.'));

  const runtimeSchemaAvailable = await db!.schema.hasTable('runs');

  const runtimeEvidence = await readRuntimeEvidence(runtimeSchemaAvailable);
  const receipt = {
    schemaVersion: 1,
    at: new Date().toISOString(),
    status,
    scenario: outageOnly ? 'outage' : 'full',
    failure: error instanceof Error ? error.message : undefined,
    paidRequests: 0,
    allocatorCutover,
    allocatorCutoverRequested: process.env.GAIA_WEB_DISTRIBUTED_CUTOVER === '1',
    postCutoverNativeRunCompletionAndRecovery: status === 'passed' && Boolean(allocatorCutover) && redisStateLoss,
    ...buildFingerprint,
    dependencyImageIds: images.map(result => result.stdout.trim()),
    postgresVersion: version.rows[0].server_version,
    actualStack: ['NativeRunEngine', 'BullMQ', 'PostgreSQL18', 'Redis8', 'persistent processing lease', 'canonical message save'],
    ...(status === 'passed' && !outageOnly ? {
      acceptedDuplicate: true, workerExitAfterDispatch: true, unknownNoRedispatch: true,
      staleAcceptRejectedWhileRunActive: true, automaticStartupRecovery: true,
      automaticIntervalRecovery: true, originalJobAutomaticallyStalled: true,
      cancellationLateCaptureRejected: true,
    } : {}),
    redisStopStartSameProcesses: status === 'passed',
    ...(status === 'passed' ? { concurrentPostgresSequenceAllocations: 100, existingPostgresSequenceMigration: true } : {}),
    ...(status === 'passed' && redisStateLoss ? { erasedQueuedJobAutomaticallyRecovered: true } : {}),
    ...(status === 'passed' && redisStateLoss ? { managedTransportReconnectionGuard: true } : {}),
    redisPersistence: redisStateLoss ? 'none' : 'AOF appendfsync always',
    redisConnectionFailureObserved: redisConnectionErrors > 0,
    dispatches, responses,
    ...runtimeEvidence,
    retainedFixture: retainFixture ? { containers, directory } : undefined,
  };
  const contents = JSON.stringify(receipt, null, 2);
  const name = `${Date.now()}-${redisStateLoss ? 'state-loss' : 'aof'}-${status}.json`;

  await writeFile(join(output, name), contents);

  if (status === 'passed' && !outageOnly) await writeFile(join(output, 'last-result.json'), contents);

  console.log(`Distributed receipt: ${join(output, name)}`);
}

async function captureBuildFingerprint() {
  const head = await docker('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true });
  const dirty = await docker('git', ['status', '--porcelain'], { cwd: root, windowsHide: true });
  const engine = await readFile(join(root, 'packages/backend-core/build/src/core/domain/services/runs/NativeRunEngine.js'));
  const composition = await readFile(join(root, 'packages/backend-core/build/src/core/infrastructure/di/index.js'));
  const worker = await readFile(join(root, 'packages/backend-core/build/src/core/infrastructure/workers/runs/startRunWorker.js'));
  const allocator = await readFile(join(root, 'packages/backend-core/build/src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.js'));
  const sequenceMigration = await readFile(join(root, 'packages/backend-core/build/src/core/infrastructure/persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js'));

  return {
    sourceHead: head.stdout.trim(),
    workingTreeDirty: Boolean(dirty.stdout.trim()),
    compiledNativeRunEngineSha256: createHash('sha256').update(engine).digest('hex'),
    compiledCompositionSha256: createHash('sha256').update(composition).digest('hex'),
    compiledRunWorkerSha256: createHash('sha256').update(worker).digest('hex'),
    compiledRunSequenceAllocatorSha256: createHash('sha256').update(allocator).digest('hex'),
    compiledRunSequenceMigrationSha256: createHash('sha256').update(sequenceMigration).digest('hex'),
  };
}

async function prepareFixture(): Promise<Record<string, string>> {
  await docker('docker', [
    'run', '-d', '--name', containers[0], '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_DB', '-e', 'POSTGRES_USER', '-e', 'POSTGRES_PASSWORD',
    'pgvector/pgvector:0.8.7-pg18-trixie',
  ], {
    env: { ...process.env, POSTGRES_DB: database, POSTGRES_USER: 'gaia_web', POSTGRES_PASSWORD: password },
    windowsHide: true,
  });
  await docker('docker', [
    'run', '-d', '--name', containers[1], '-p', `127.0.0.1:${await freePort()}:6379`,
    'redis:8', 'redis-server', '--save', '', '--appendonly', redisStateLoss ? 'no' : 'yes', '--appendfsync', 'always',
  ], { windowsHide: true });

  const pgPort = await mappedPort(containers[0], '5432/tcp');
  const redisPort = await mappedPort(containers[1], '6379/tcp');

  await until(async () => {
    const ready = await docker('docker', [
      'exec', containers[0], 'pg_isready', '-h', '127.0.0.1', '-U', 'gaia_web', '-d', database,
    ], { windowsHide: true }).catch(() => undefined);

    return Boolean(ready?.stdout.includes('accepting connections'));
  }, 'Owned PostgreSQL startup');
  db = createKnex({
    client: 'pg',
    connection: { host: '127.0.0.1', port: pgPort, user: 'gaia_web', password, database },
  });
  await db.raw('SELECT 1');

  base = `http://127.0.0.1:${await freePort()}`;

  const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');

  await writeFile(join(directory, 'config.yaml'), template);

  const env = fixtureEnvironment(template, root, directory, base, base, directory, { offline: true });

  return Object.assign(env, {
    GAIA_WEB_DISTRIBUTED_ACCEPTANCE: '1',
    GAIA_DEPLOYMENT_MODE: 'distributed',
    DATABASE_TYPE: 'pg',
    POSTGRES_DATABASE_URL: '127.0.0.1',
    POSTGRES_PORT: String(pgPort),
    POSTGRES_USER: 'gaia_web',
    POSTGRES_PASSWORD: password,
    POSTGRES_DATABASE_NAME: database,
    POSTGRES_DATABASE_SSL_ENABLED: 'false',
    REDIS_ENABLED: 'true',
    REDIS_URL: `redis://127.0.0.1:${redisPort}`,
    QUEUE_PROVIDER: 'bullmq',
    GAIA_ROUTING_PROVIDER: 'redis',
    GAIA_RATE_LIMIT_PROVIDER: 'redis',
    USER_EVENTS_DELIVERY_MODE: 'durable',
    MAINTENANCE_HOST_MODE: 'dedicated-worker',
    MAINTENANCE_LOCK_ENABLED: 'true',
    BLOB_STORAGE_ENABLED: 'false',
    RUNS_IN_MEMORY_FAIL_INTERRUPTED_ON_STARTUP_ENABLED: 'false',
    EMBEDDING_INDEXING_HOST_MODE: 'disabled',
    MEMORY_INDEXING_HOST_MODE: 'dedicated-worker',
    CONVERSATION_RECALL_INDEXING_HOST_MODE: 'disabled',
    CODE_REVIEW_WORKER_HOST_MODE: 'disabled',
    GAIA_CONFIG_queues_registry_runs_leaseDurationMs: '1500',
    GAIA_CONFIG_queues_registry_runs_recovery_enabled: 'true',
    GAIA_CONFIG_queues_registry_runs_recovery_intervalMs: '1000',
    LOG_LEVEL: 'info',
  });
}

async function authenticate(env: Record<string, string>): Promise<void> {
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web', origin: base },
    body: JSON.stringify({ email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD }),
  });

  assert.equal(login.status, 200);
  cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  csrf = String((await login.json() as Record<string, unknown>).csrfToken);
}

async function qualifyAcceptedDuplicate(): Promise<void> {
  const accepted = await createRun('accepted');

  await terminal(accepted, 'completed');
  await duplicate(accepted);

  assert.equal(dispatchCount('accepted'), 1, 'Completed duplicate cannot dispatch again');

  const saved = await request(`/runs/${accepted}/result`);
  const message = saved.message as Record<string, unknown>;

  assert((message.webSources as { entries: unknown[] }).entries.length > 0, 'Canonical save contains observed evidence');

  const references = await db!('web_capture_references').select('captureId').limit(1);

  assert(references.length > 0, 'Canonical save pins captures');
}

async function qualifyWorkerLoss(worker: ChildProcess, env: Record<string, string>): Promise<ChildProcess> {
  const crashed = await createRun('crash');

  await until(() => dispatchCount('crash') === 1, 'Provider dispatch barrier');

  const operation = await db!('web_retrieval_operations').where({ runId: crashed }).first();
  const lease = await db!('run_processing_leases').where({ runId: crashed }).first();

  assert(operation && lease && operation.status === 'dispatched');

  worker.kill('SIGKILL');
  await until(() => worker.exitCode !== null || worker.signalCode !== null, 'Crashed worker exit');
  await delay(Math.max(0, new Date(lease.expiresAt).getTime() - Date.now()) + 100);

  assert.equal((await db!('runs').where({ id: crashed }).first()).status, 'running');

  const staleScope = {
    userId: operation.userId,
    conversationId: operation.conversationId,
    runId: crashed,
    leaseOwnerId: lease.ownerId,
  };
  const accepted = await new KnexWebRetrievalRepository(db!).accept(
    staleScope, operation.toolInvocationId, operation.claimVersion, [], {},
  );

  assert.equal(accepted, false, 'Expired worker cannot accept while Run remains active');

  const replacement = await start('worker', env);

  await terminal(crashed);

  assert(recoverySources.has('startup'), 'Candidate startup scheduler recovered the stale Run');
  await assertRecoveredUnknown(crashed, 'crash');
  // The original queue lock uses production BullMQ defaults. Wait for its real
  // stalled scan as well as the separate PostgreSQL recovery queue to settle.
  await until(() => stalledJobs.has(crashed), 'Automatic BullMQ stalled-job scan');
  await until(async () => ['completed', 'failed'].includes(await (await queue!.getJob(crashed))!.getState()), 'Original stalled job settlement');

  assert.equal(dispatchCount('crash'), 1, 'Unknown outcome cannot redispatch after process loss');
  assert.equal((await db!('web_captures').where({ runId: crashed })).length, 0, 'Unknown result is not evidence');

  return replacement;
}

async function qualifyIntervalRecovery(worker: ChildProcess, env: Record<string, string>): Promise<ChildProcess> {
  const standby = await start('worker', env);
  const runId = await createRun('interval');

  await until(() => dispatchCount('interval') === 1, 'Interval recovery dispatch barrier');

  const owner = dispatchWorkers.get('gaia-web-interval');

  assert(owner === worker || owner === standby);
  owner.kill('SIGKILL');
  await until(() => owner.exitCode !== null || owner.signalCode !== null, 'Interval worker exit');
  await terminal(runId);

  assert(recoverySources.has('interval'), 'Already-running candidate scheduler recovered the lost worker');
  await assertRecoveredUnknown(runId, 'interval');

  return owner === worker ? standby : worker;
}

async function assertRecoveredUnknown(runId: string, marker: string): Promise<void> {
  const job = await recoveryQueue!.getJob(runId);

  assert(job, 'Candidate scheduler created the recovery job without fixture queue.add');
  await until(async () => ['completed', 'failed'].includes(await job.getState()), 'Automatic recovery job settlement');

  assert.equal(dispatchCount(marker), 1, 'Uncertain provider dispatch is never repeated');
  assert.equal((await db!('web_captures').where({ runId })).length, 0);

  const operation = await db!('web_retrieval_operations').where({ runId }).first();

  assert.equal(operation.status, 'dispatched', 'Uncertain operation retains its dispatched reservation');

  const attempts = await db!('web_retrieval_attempts').where({ toolInvocationId: operation.toolInvocationId });

  assert.equal(attempts.length, 1, 'Recovery retains exactly one reserved attempt');
  assert.equal(attempts[0].status, 'dispatched');
}

async function qualifyRedisOutage(api: ChildProcess, worker: ChildProcess): Promise<void> {
  const runId = await createRun('outage');

  await until(() => dispatchCount('outage') === 1, 'Redis outage dispatch barrier');

  const owner = dispatchWorkers.get('gaia-web-outage');

  assert.equal(owner, worker);

  const acceptedDispatches = dispatchCount('accepted');
  let queuedRun: string | undefined;

  if (redisStateLoss) {
    await queue!.pause();
    await recoveryQueue!.pause();
    queuedRun = await createRun('accepted');

    assert.equal((await request(`/runs/${queuedRun}`)).status, 'queued');
    assert.equal(dispatchCount('accepted'), acceptedDispatches, 'Paused queue has not dispatched the queued provider request');
    await holdExecutionTransportReadiness(worker, true);
  }

  const errorsBeforeOutage = redisConnectionErrors;
  const originalPort = await mappedPort(containers[1], '6379/tcp');

  await docker('docker', ['stop', '--time', '1', containers[1]], { windowsHide: true });

  try {
    const stopped = await docker('docker', ['inspect', '--format', '{{.State.Running}}', containers[1]], { windowsHide: true });

    assert.equal(stopped.stdout.trim(), 'false', 'The owned Redis process is really stopped');
    await delay(5_000);

    assert(redisConnectionErrors > errorsBeforeOutage, 'A real Redis connection failure was observed');
    assert.equal(api.exitCode, null);
    assert.equal(worker.exitCode, null);
  } finally {
    await docker('docker', ['start', containers[1]], { windowsHide: true });
  }

  assert.equal(await mappedPort(containers[1], '6379/tcp'), originalPort, 'Owned Redis restart retains the endpoint');
  await until(async () => {
    const pong = await docker('docker', ['exec', containers[1], 'redis-cli', 'ping'], { windowsHide: true }).catch(() => undefined);

    return pong?.stdout.trim() === 'PONG';
  }, 'Owned Redis restart');
  await Promise.race([
    queue!.getJobCounts('active'),
    delay(20_000, undefined, { ref: false }).then(() => { throw new Error('Redis client reconnect deadline'); }),
  ]);
  await until(async () => await redisConnected(api) && await redisConnected(worker), 'Candidate Redis managers reconnect');

  if (redisStateLoss) assert.equal(await queue!.getJob(runId), undefined, 'Owned Redis restart really lost the in-flight queue job');

  if (queuedRun) assert.equal(await queue!.getJob(queuedRun), undefined, 'Owned Redis restart really lost the original queued job');

  if (queuedRun) {
    await until(async () => {
      const job = await recoveryQueue!.getJob(queuedRun);

      return (await request(`/runs/${queuedRun}`)).status !== 'queued'
        || Boolean(job && await job.getState() === 'delayed');
    }, 'Recovered queue job transport readiness deferral');

    assert.equal((await request(`/runs/${queuedRun}`)).status, 'queued', 'BullMQ reconnect cannot start a Run while its event transport is unavailable');

    const deferredJob = await recoveryQueue!.getJob(queuedRun);

    assert(deferredJob, 'Recovery created the queued job before transport admission');
    assert.equal(deferredJob.attemptsMade, 0, 'Transport readiness deferral does not consume a queue attempt');
    assert.equal(dispatchCount('accepted'), acceptedDispatches, 'No provider request starts while Run transport is unavailable');
    await holdExecutionTransportReadiness(worker, false);
  }

  owner!.send({ type: 'release' });
  await terminal(runId, 'completed');

  const events = await db!('run_events').where({ runId }).orderBy('sequence').select('sequence');

  assert.deepEqual(events.map(event => event.sequence), Array.from({ length: events.length }, (_, index) => index + 1), 'Redis state loss does not reuse or skip persisted event sequences');
  assert.equal(dispatchCount('outage'), 1, 'Redis reconnect cannot duplicate a provider request');
  assert.equal((await db!('web_captures').where({ runId })).length, 1);

  const operation = await db!('web_retrieval_operations').where({ runId }).first();

  assert.equal(operation.status, 'accepted');
  assert.equal((await db!('web_retrieval_attempts').where({ toolInvocationId: operation.toolInvocationId })).length, 1);
  assert.equal(api.exitCode, null, 'API survives Redis stop/start');
  assert.equal(worker.exitCode, null, 'Worker survives Redis stop/start');

  if (queuedRun) {
    await terminal(queuedRun, 'completed');

    const recoveredJob = await recoveryQueue!.getJob(queuedRun);

    assert(recoveredJob, 'The ordinary scheduler recreated the erased queued job');
    await until(async () => await recoveredJob.getState() === 'completed', 'Recovered queue job successful settlement');

    const settledJob = await recoveryQueue!.getJob(queuedRun);

    assert(settledJob, 'The automatically recovered job remains retained after successful settlement');
    assert.equal(settledJob.attemptsMade, 1, 'Only the successful execution consumes a queue attempt');
    assert(!settledJob.failedReason, 'The recovered queued job has no failed attempt');
    assert(recoverySources.has('interval'), 'The ordinary PostgreSQL recovery scan recreated the erased queued job');
    assert.equal(dispatchCount('accepted'), acceptedDispatches + 1, 'A lost queued job dispatches exactly one provider request after automatic recovery');
    assert.equal((await db!('web_captures').where({ runId: queuedRun })).length, 1);

    const queuedOperation = await db!('web_retrieval_operations').where({ runId: queuedRun }).first();

    assert.equal(queuedOperation.status, 'accepted');
    assert.equal((await db!('web_retrieval_attempts').where({ toolInvocationId: queuedOperation.toolInvocationId })).length, 1);
  }
}

async function redisConnected(child: ChildProcess): Promise<boolean> {
  return new Promise((done, reject) => {
    const timeout = setTimeout(() => {
      child.off('message', receive);
      reject(new Error('Candidate Redis readiness IPC deadline'));
    }, 2_000);
    const receive = (message: unknown) => {
      const data = ipcMessage(message);

      if (data?.type !== 'redis_status') return;

      clearTimeout(timeout);
      child.off('message', receive);
      done(data.connected === true);
    };

    child.on('message', receive);
    child.send({ type: 'redis_status' });
  });
}

async function holdExecutionTransportReadiness(child: ChildProcess, hold: boolean): Promise<void> {
  await new Promise<void>((done, reject) => {
    const timer = setTimeout(() => {
      child.off('message', receive);
      reject(new Error('Transport readiness IPC deadline'));
    }, 2_000);
    const receive = (message: unknown) => {
      const data = ipcMessage(message);

      if (data?.type !== 'execution_transport' || data.held !== hold) return;

      clearTimeout(timer);
      child.off('message', receive);
      done();
    };

    child.on('message', receive);
    child.send({ type: 'execution_transport', hold });
  });
}

async function qualifyDurableSequenceAllocation(): Promise<void> {
  const { KnexRunEventSequenceGenerator } = await import('../../../build/src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.js');
  const runId = await createRun('accepted');

  await terminal(runId, 'completed');

  const competingConnection = createKnex({ client: 'pg', connection: db!.client.config.connection });

  try {
    const first = new KnexRunEventSequenceGenerator(db!);
    const second = new KnexRunEventSequenceGenerator(competingConnection);
    const before = (await db!('run_event_sequences').where({ runId }).first()).lastSequence as number;
    const allocated = await Promise.all(Array.from({ length: 100 }, (_, index) => (index % 2 ? first : second).next(runId)));

    allocated.sort((left, right) => left - right);

    assert.deepEqual(allocated, Array.from({ length: 100 }, (_, index) => before + index + 1));
    await Promise.all([first.initialize(runId, 0), second.initialize(runId, before)]);
    await first.clear(runId);

    assert.equal(await second.next(runId), before + 101, 'Independent PostgreSQL allocators retain unappended identities across reinitialization and terminal cleanup');
  } finally {
    await competingConnection.destroy();
  }

  console.log('Distributed qualification: concurrent PostgreSQL sequence allocation passed');
}

async function qualifyExistingSequenceMigration(): Promise<void> {
  const { up } = await import('../../../build/src/core/infrastructure/persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js');
  const { KnexRunEventSequenceGenerator } = await import('../../../build/src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.js');

  await db!.transaction(async transaction => {
    // This dedicated schema belongs only to the disposable qualification DB.
    const schema = `sequence_migration_${nonce}`;

    await transaction.schema.createSchema(schema);
    await transaction.raw('SET LOCAL search_path TO ??', [schema]);
    await transaction.schema.createTable('runs', table => table.uuid('id').primary());
    await transaction.schema.createTable('run_events', table => {
      table.uuid('runId');
      table.integer('sequence');
    });
    await transaction.schema.createTable('run_recovery_projections', table => {
      table.uuid('runId').primary();
      table.integer('latestSequence');
    });

    const [active, pruned, empty] = [randomUUID(), randomUUID(), randomUUID()];

    await transaction('runs').insert([active, pruned, empty].map(id => ({ id })));
    await transaction('run_events').insert({ runId: active, sequence: 7 });
    await transaction('run_recovery_projections').insert([
      { runId: active, latestSequence: 3 }, { runId: pruned, latestSequence: 100 },
    ]);
    await up(transaction);

    const sequences = new KnexRunEventSequenceGenerator(transaction);

    assert.equal(await sequences.next(active), 8);
    assert.equal(await sequences.next(pruned), 101, 'PostgreSQL migration preserves pruned-event projection identities');
    assert.equal(await sequences.next(empty), 1);
  });
  console.log('Distributed qualification: existing PostgreSQL sequence migration passed');
}

async function qualifyCancellation(worker: ChildProcess): Promise<void> {
  const cancelled = await createRun('cancel');

  await until(() => dispatchCount('cancel') === 1, 'Cancellation dispatch barrier');
  await request(`/runs/${cancelled}/cancel`, {});
  worker.send({ type: 'release' });
  await until(() => responses.includes('gaia-web-cancel'), 'Late provider success despite abort');
  await terminal(cancelled, 'cancelled');

  assert.equal(dispatchCount('cancel'), 1);

  await duplicate(cancelled);

  assert.equal((await db!('web_captures').where({ runId: cancelled })).length, 0, 'Cancelled late reply cannot create captures');
  assert.equal(dispatchCount('cancel'), 1, 'Cancelled duplicate cannot dispatch');
}

function dispatchCount(marker: string): number {
  return dispatches.filter(query => query === `gaia-web-${marker}`).length;
}

async function start(role: 'api' | 'worker', env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./support/distributed/WebDistributedProcess.ts', import.meta.url))], {
    cwd: directory,
    env: { ...env, GAIA_PROCESS_ROLE: role },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });

  children.push(child);

  let logs = '';

  for (const output of [child.stdout, child.stderr]) {
    output?.on('data', value => {
      let safe = String(value);

      for (const [key, secret] of Object.entries(env)) {
        if (/KEY|TOKEN|SECRET|PASSWORD/.test(key) && secret.length > 8) safe = safe.replaceAll(secret, '[redacted]');
      }

      logs = (logs + safe).slice(-4000);
      childLogs.set(child, logs);

      if (safe.includes('Recovered stale runs')) {
        if (/startup/.test(safe)) recoverySources.add('startup');
        if (/interval/.test(safe)) recoverySources.add('interval');
      }

      if (safe.startsWith('Distributed fixture')) console.log(`${role}: ${safe.trim()}`);
    });
  }

  child.on('message', message => {
    const data = ipcMessage(message);

    if (data?.type === 'vendor_dispatch') {
      dispatches.push(String(data.query));
      dispatchWorkers.set(String(data.query), child);
    }

    if (data?.type === 'vendor_response') responses.push(String(data.query));
  });
  await new Promise<void>((done, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${role} startup deadline: ${logs}`)), 180_000);

    child.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error(`${role} startup exit: ${logs}`));
    });
    child.on('message', message => {
      if (ipcMessage(message)?.type === 'ready') {
        clearTimeout(timeout);
        done();
      }
    });
  });

  return child;
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  const exited = new Promise<void>(done => child.once('exit', () => done()));
  const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);

  if (child.connected) child.send({ type: 'shutdown' });
  else child.kill('SIGKILL');

  try { await exited; } finally { clearTimeout(timeout); }
}

function ipcMessage(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

async function request(route: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}/api/v1${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { cookie, origin: base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrf, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });

  assert([200, 202].includes(response.status), `Disposable API ${response.status} at ${route}`);

  return await response.json() as Record<string, unknown>;
}

async function createRun(marker: string): Promise<string> {
  const conversation = await request('/conversations', { title: `Web ${marker}`, model: 'openai/gpt-5.4-mini' });
  const run = await request('/runs', {
    conversationId: conversation.id,
    model: 'openai/gpt-5.4-mini',
    content: [{ type: 'text', text: `gaia-web-${marker}` }],
    tools: [{ name: 'web' }],
    settings: { maxTokens: 1024, reasoningEffort: 'none' },
    providerStreamingEnabled: false,
  });

  return String(run.runId);
}

async function duplicate(runId: string): Promise<void> {
  const jobs = await queue!.getJobs(['active', 'completed', 'wait', 'failed']);
  const original = jobs.find(job => job.data.payload.runId === runId);

  assert(original, 'Original durable queue payload');

  const duplicateJob = await queue!.add('run', original.data, { jobId: randomUUID() });

  await until(async () => ['completed', 'failed'].includes(await duplicateJob.getState()), 'Duplicate queue delivery');
}

async function terminal(runId: string, expected?: string): Promise<void> {
  await until(async () => {
    const run = await request(`/runs/${runId}`);

    if (!['completed', 'cancelled', 'failed'].includes(String(run.status))) return false;

    if (expected) assert.equal(run.status, expected, `Terminal error: ${String(run.errorCode)} ${String(run.errorMessage)}`);

    return true;
  }, 'Run terminal state');
}

async function until(condition: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 120_000;

  while (Date.now() < deadline) {
    if (await condition()) return;

    await delay(100);
  }

  throw new Error(`${label} deadline`);
}

async function mappedPort(container: string, port: string): Promise<number> {
  const result = await docker('docker', ['port', container, port], { windowsHide: true });
  const match = result.stdout.trim().match(/^127\.0\.0\.1:(\d+)$/);

  assert(match);

  return Number(match[1]);
}

async function freePort(): Promise<number> {
  const server = createServer();

  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));

  const address = server.address();

  assert(address && typeof address === 'object');
  await new Promise<void>(done => server.close(() => done()));

  return address.port;
}
