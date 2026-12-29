import assert from 'node:assert/strict';
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, open, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client, Connection, WorkflowNotFoundError } from '@temporalio/client';
import { connectionOptions } from '../../../src/modules/workflows/infrastructure/temporal/TemporalConnection.js';
import { faultTemporalProfile, openDatabase, migrate, system, workerMain } from './WorkflowFaultWorker.fixture.ts';

async function freePort() {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}
async function wait<T>(read: () => Promise<T | undefined>, ms = 190_000): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const found = await read();
    if (found !== undefined) return found;
    await delay(250);
  }
  throw new Error('Timed out waiting for durable fixture state');
}
async function stop(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}
async function localTemporal(filename: string, address: string) {
  const binary = process.env.GAIA_WORKFLOW_TEST_TEMPORAL_CLI;
  if (!binary) throw new Error('Set GAIA_WORKFLOW_TEST_TEMPORAL_CLI to a local Temporal CLI binary');
  const child = spawn(
    binary,
    [
      'server',
      'start-dev',
      '--ip',
      '127.0.0.1',
      '--port',
      address.split(':')[1],
      '--headless',
      '--db-filename',
      filename,
    ],
    { windowsHide: true, stdio: 'ignore' },
  );

  try {
    await wait(async () => {
      if (child.exitCode !== null) throw new Error('Fixture Temporal exited ' + child.exitCode);
      try {
        const c = await Connection.connect({ address, connectTimeout: 500 });
        await c.workflowService.getSystemInfo({});
        await c.close();
        return true;
      } catch {
        return undefined;
      }
    }, 30000);
    return child;
  } catch (error) {
    await stop(child);
    throw error;
  }
}
async function backup(source: string, target: string) {
  const db = openDatabase(source);
  try {
    const cn = await db.client.acquireConnection();
    try {
      await cn.backup(target);
    } finally {
      await db.client.releaseConnection(cn);
    }
  } finally {
    await db.destroy();
  }
}
function launchWorker(args: string[]) {
  return fork(fileURLToPath(import.meta.url), ['worker', ...args], {
    windowsHide: true,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
}
async function qualifyRepeat() {
  const folder = await mkdtemp(join(tmpdir(), 'gaia-workflow-repeat-'));
  const db = openDatabase(join(folder, 'workflow.sqlite'));
  let count = 0;
  const destination = createServer((req, res) => {
    req.resume();
    count++;
    if (count === 1) {
      res.destroy();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'replacement' }));
  }).listen(0, '127.0.0.1');
  await once(destination, 'listening');

  try {
    await migrate(db);
    const endpoint = 'http://127.0.0.1:' + (destination.address() as { port: number }).port;
    const { service, worker, effects } = system(db, 'native', endpoint, false);
    const doc = await service.create('qa', {
      name: 'Repeat',
      draft: {
        schemaVersion: 1,
        entry: 'effect',
        nodes: [
          {
            id: 'effect',
            kind: 'tool',
            function: { kind: 'registered', name: 'fixture_destination_write' },
            arguments: { target: { literal: 'exact destination' } },
          },
          { id: 'out', kind: 'output', value: { from: 'step', nodeId: 'effect' } },
        ],
        edges: [{ id: 'ok', from: 'effect', outcome: 'success', to: 'out' }],
      },
    });
    await service.publish('qa', doc.id, 1, 'publish');
    const run = await service.start('qa', doc.id, {}, 'start');
    await worker.advanceNextNative();
    assert.equal((await service.execution('qa', run.id)).status, 'needs_attention');

    const [prior] = await service.steps('qa', run.id);
    await service.resolve(
      'qa',
      run.id,
      {
        stepId: prior.id,
        outcome: 'repeat',
        evidence: 'Operator accepts ambiguity on this isolated receipt',
        acknowledgeDuplicateRisk: true,
      },
      'repeat',
    );
    await worker.advanceNextNative();
    const replacement = (await service.steps('qa', run.id)).find((step) => step.supersedesOccurrenceId === prior.id)!;
    const old = await effects.getApproval('qa', prior.operationId),
      fresh = await effects.getApproval('qa', replacement.operationId);
    assert.equal(fresh.status, 'pending');
    assert.notEqual(fresh.requestHash, old.requestHash);
    assert.equal(count, 1);
    assert.deepEqual(fresh.argumentsPreview, { target: 'exact destination' });
    await assert.rejects(effects.decideApproval('qa', replacement.operationId, 'approve', old.requestHash));
    await effects.decideApproval('qa', replacement.operationId, 'approve', fresh.requestHash, 'fresh-approval');
    await wait(async () => {
      await worker.advanceNextNative();
      const state = await service.execution('qa', run.id);
      return state.status === 'completed' ? state : undefined;
    }, 20000);
    assert.equal(count, 2);
    assert.equal(
      (await service.steps('qa', run.id)).find((step) => step.id === prior.id)?.supersededByOccurrenceId,
      replacement.id,
    );

    const linked = await service.rerun('qa', run.id, 'linked');
    assert.equal(linked.rerunOfExecutionId, run.id);
    console.log(
      JSON.stringify({
        executionId: run.id,
        priorOperation: prior.operationId,
        replacementOperation: replacement.operationId,
        linkedRerun: linked.id,
        writesBeforeFreshApproval: 1,
        writesAfter: 2,
      }),
    );
  } finally {
    await db.destroy();
    destination.closeAllConnections();
    await new Promise<void>((resolve) => destination.close(() => resolve()));
  }
}

async function qualifyCut(mode: string, cut: string) {
  if (!['native', 'temporal-self-hosted'].includes(mode)) throw new Error('Commit-cut fixtures require a local runtime');
  const folder = await mkdtemp(join(tmpdir(), 'gaia-commit-cut-'));
  const filename = join(folder, 'workflow.sqlite'),
    address = '127.0.0.1:' + (await freePort()),
    taskQueue = 'cut-' + randomUUID();
  const db = openDatabase(filename);
  let writes = 0,
    server: ChildProcess | undefined,
    worker: ChildProcess | undefined;
  const destination = createServer((req, res) => {
    req.resume();
    writes++;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'receipt' }));
  }).listen(0, '127.0.0.1');
  await once(destination, 'listening');
  const endpoint = 'http://127.0.0.1:' + (destination.address() as { port: number }).port;

  try {
    await migrate(db);
    if (mode !== 'native') server = await localTemporal(join(folder, 'temporal.sqlite'), address);
    const { service } = system(db, mode, endpoint, false);
    const w = await service.create('qa', {
      name: 'Commit cut',
      draft: {
        schemaVersion: 1,
        entry: 'write',
        nodes: [
          {
            id: 'write',
            kind: 'tool',
            function: { kind: 'registered', name: 'fixture_destination_write' },
            arguments: {},
          },
          { id: 'done', kind: 'output', value: { from: 'step', nodeId: 'write' } },
        ],
        edges: [{ id: 'ok', from: 'write', outcome: 'success', to: 'done' }],
      },
    });
    await service.publish('qa', w.id, 1, 'publish');
    const run = await service.start('qa', w.id, {}, 'run');
    worker = launchWorker([filename, mode, endpoint, address, taskQueue, 'enabled', cut]);
    let stoppedAt = '';
    worker.on('message', (msg) => {
      if (msg === cut) stoppedAt = msg;
    });
    await wait(async () => stoppedAt || undefined, 90000);
    await stop(worker);
    worker = launchWorker([filename, mode, endpoint, address, taskQueue, 'enabled']);
    const expected = cut === 'before-send' ? 'needs_attention' : 'completed';
    await wait(async () => {
      const e = await service.execution('qa', run.id);
      return e.status === expected ? e : undefined;
    });
    assert.equal(writes, cut === 'before-send' ? 0 : 1);
    console.log(JSON.stringify({ mode, cut, executionId: run.id, writes, status: expected }));
  } finally {
    await stop(worker);
    await stop(server);
    await db.destroy();
    destination.closeAllConnections();
    await new Promise<void>((resolve) => destination.close(() => resolve()));
  }
}

async function closeCloudFixture(client: Client, ids: string[], taskQueue: string) {
  try {
    for (const id of ids) {
      const workflowId = 'gaia-' + id;
      try {
        const state = await client.workflow.getHandle(workflowId).describe();
        if (state.status.name === 'RUNNING' && state.taskQueue === taskQueue) {
          await client.workflow.getHandle(workflowId, state.runId).terminate('End isolated restore qualification');
        }
      } catch (error) {
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    }
  } finally {
    await client.connection.close();
  }
}

type FaultService = ReturnType<typeof system>['service'];
type DestinationReceipt = { id: string; operation: string };

function awaitExecution(service: FaultService, id: string, expected: string) {
  return wait(async () => {
    const run = await service.execution('qa', id);
    return run.status === expected ? run : undefined;
  });
}

async function confirmPartition(
  phase: string,
  service: FaultService,
  workflowId: string,
  records: () => Promise<DestinationReceipt[]>,
  ownedExecutions: string[],
  cloud?: Client,
) {
  const run = await service.start('qa', workflowId, { input: phase }, phase);
  ownedExecutions.push(run.id);
  await awaitExecution(service, run.id, 'needs_attention');
  const [step] = await service.steps('qa', run.id);
  const receipt = (await records()).find((row) => row.operation === step.operationId);
  assert.equal(Boolean(receipt), phase === 'partition-after-commit');

  const outcome = receipt ? 'completed' : 'failed';
  await service.resolve(
    'qa',
    run.id,
    {
      stepId: step.id,
      outcome,
      evidence: 'Read the independent fixture journal',
      ...(receipt ? { output: receipt } : {}),
    },
    phase + '-resolve',
  );
  await awaitExecution(service, run.id, outcome);
  if (cloud) {
    const handle = cloud.workflow.getHandle('gaia-' + run.id);
    await wait(async () => (await handle.describe()).status.name !== 'RUNNING' || undefined);
    assert.equal((await handle.result()).status, outcome);
  }
}

async function checkpointCloudRun(cloud: Client | undefined, executionId: string, taskQueue: string) {
  if (!cloud) return undefined;
  const running = await cloud.workflow.getHandle('gaia-' + executionId).describe();
  assert.equal(running.status.name, 'RUNNING');
  assert.equal(running.taskQueue, taskQueue);
  return running.runId;
}

async function confirmTemporalRestore(
  profile: ReturnType<typeof faultTemporalProfile> | undefined,
  cloud: Client | undefined,
  executionId: string,
  continuedCloudRunId: string | undefined,
) {
  if (!profile) return {};
  const connection = cloud?.connection ?? (await Connection.connect(await connectionOptions(profile)));
  try {
    const client = new Client({ connection, namespace: profile.namespace });
    const handle = client.workflow.getHandle('gaia-' + executionId);
    const terminal = await wait(async () => {
      const state = await handle.describe();
      return state.status.name === 'RUNNING' ? undefined : state;
    });
    assert.equal(terminal.status.name, 'COMPLETED');
    assert.equal(terminal.taskQueue, profile.taskQueue);
    if (continuedCloudRunId) assert.equal(terminal.runId, continuedCloudRunId);
    const receipt = await handle.result();
    assert.equal(receipt.executionId, executionId);
    assert.equal(receipt.status, 'completed');
    return { taskQueue: profile.taskQueue, terminalHash: receipt.resultHash, continuedCloudRunId };
  } finally {
    if (!cloud) await connection.close();
  }
}

async function qualify(mode: string) {
  const folder = await mkdtemp(join(tmpdir(), 'gaia-workflow-fault-' + mode + '-'));
  const checkpoint = join(folder, 'backup');
  await mkdir(checkpoint);
  const restored = join(folder, 'restored');
  await mkdir(restored);
  let state = join(folder, 'gaia.sqlite'),
    remote = join(folder, 'temporal.sqlite');
  const ledger = join(folder, 'provider.jsonl');
  const taskQueue = 'fault-' + randomUUID(),
    address = '127.0.0.1:' + (await freePort());
  const selfHosted = mode === 'temporal-self-hosted';
  const profile = mode === 'native' ? undefined : faultTemporalProfile(mode, address, taskQueue);
  const ownedExecutions: string[] = [];
  let cloud: Client | undefined;
  let writes = 0,
    phase = 'partition-before-commit';
  let worker: ChildProcess | undefined, server: ChildProcess | undefined;
  const destination = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];

      for await (const chunk of req) chunks.push(chunk as Buffer);

      const body = JSON.parse(Buffer.concat(chunks).toString());
      writes++;
      if (phase === 'partition-before-commit') {
        res.destroy();
        return;
      }
      const receipt = { id: randomUUID(), operation: body.operation };
      const f = await open(ledger, 'a');

      try {
        await f.writeFile(JSON.stringify(receipt) + '\n');
        await f.sync();
      } finally {
        await f.close();
      }

      if (phase === 'partition-after-commit') {
        res.destroy();
        return;
      }
      if (phase === 'hold-ack') return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(receipt));
    } catch {
      res.destroy();
    }
  }).listen(0, '127.0.0.1');
  await once(destination, 'listening');
  const endpoint = 'http://127.0.0.1:' + (destination.address() as { port: number }).port + '/receipt';
  let db = openDatabase(state);
  const records = async (): Promise<DestinationReceipt[]> => {
    try {
      return (await readFile(ledger, 'utf8'))
        .trim()
        .split('\n')
        .map((v) => JSON.parse(v));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  };

  try {
    await migrate(db);
    if (selfHosted) server = await localTemporal(remote, address);
    if (profile && mode === 'temporal-cloud') {
      const connection = await Connection.connect(await connectionOptions(profile));
      cloud = new Client({ connection, namespace: profile.namespace });
    }
    let { service } = system(db, mode, endpoint, false);
    const workflow = await service.create('qa', {
      name: 'Fault qualification',
      draft: {
        schemaVersion: 1,
        entry: 'write',
        nodes: [
          {
            id: 'write',
            kind: 'tool',
            function: { kind: 'registered', name: 'fixture_destination_write' },
            arguments: { receipt: { from: 'input' } },
          },
          { id: 'done', kind: 'output', value: { from: 'step', nodeId: 'write' } },
        ],
        edges: [{ id: 'ok', from: 'write', outcome: 'success', to: 'done' }],
      },
    });
    await service.publish('qa', workflow.id, workflow.revision, 'publish');
    worker = launchWorker([state, mode, endpoint, address, taskQueue, 'enabled']);

    for (const test of ['partition-before-commit', 'partition-after-commit']) {
      phase = test;
      await confirmPartition(test, service, workflow.id, records, ownedExecutions, cloud);
    }

    phase = 'hold-ack';
    const run = await service.start('qa', workflow.id, { input: 'snapshot' }, 'restore');
    ownedExecutions.push(run.id);
    const [step] = await service.steps('qa', run.id);
    const accepted = await wait(async () => (await records()).find((r) => r.operation === step.operationId));
    const continuedCloudRunId = await checkpointCloudRun(cloud, run.id, taskQueue);
    const writesAtCheckpoint = writes;
    assert.equal(writesAtCheckpoint, 3);
    await backup(state, join(checkpoint, 'gaia.sqlite'));
    if (server) await backup(remote, join(checkpoint, 'temporal.sqlite'));
    await stop(worker);
    worker = undefined;
    await stop(server);
    server = undefined;
    await db.destroy();
    state = join(restored, 'gaia.sqlite');
    remote = join(restored, 'temporal.sqlite');
    await copyFile(join(checkpoint, 'gaia.sqlite'), state);
    if (selfHosted) {
      await copyFile(join(checkpoint, 'temporal.sqlite'), remote);
      server = await localTemporal(remote, address);
    }
    db = openDatabase(state);
    ({ service } = system(db, mode, endpoint, true));
    phase = 'unexpected-write';
    worker = launchWorker([state, mode, endpoint, address, taskQueue, 'hold']);
    await awaitExecution(service, run.id, 'needs_attention');
    assert.equal(writes, writesAtCheckpoint);
    assert.equal((await records()).filter((r) => r.operation === step.operationId).length, 1);
    await service.resolve(
      'qa',
      run.id,
      {
        stepId: step.id,
        outcome: 'completed',
        evidence: 'Compared independent committed fixture receipt ' + accepted.id,
        output: accepted,
      },
      'external-proof',
    );
    const done = await awaitExecution(service, run.id, 'completed');
    assert.deepEqual(done.output, accepted);

    const temporalReceipt = await confirmTemporalRestore(profile, cloud, run.id, continuedCloudRunId);
    const externalWritesAfterRestore = writes - writesAtCheckpoint;
    assert.equal(externalWritesAfterRestore, 0);
    console.log(
      JSON.stringify({
        mode,
        workflowId: workflow.id,
        executionId: run.id,
        externalReceipt: accepted.id,
        beforeCommit: 'confirmed-absent',
        afterCommit: 'confirmed-present',
        workerKilled: true,
        restoredGaia: true,
        restoredTemporal: selfHosted,
        ...temporalReceipt,
        checkpointOperation: step.operationId,
        destinationRequests: writes,
        committedDestinationReceipts: (await records()).length,
        externalWritesAfterRestore,
        status: done.status,
        fixture: folder,
      }),
    );
  } finally {
    await stop(worker);
    await stop(server);
    await db.destroy();
    destination.closeAllConnections();
    await new Promise<void>((resolve) => destination.close(() => resolve()));
    if (cloud) await closeCloudFixture(cloud, ownedExecutions, taskQueue);
  }
}
if (process.argv[2] === 'worker') await workerMain();
else if (process.argv[2] === '--repeat') await qualifyRepeat();
else if (process.argv[2] === '--cuts') {
  for (const cut of ['before-send', 'after-receipt', 'after-step-commit'])
    await qualifyCut(process.argv[3] ?? 'native', cut);
} else {
  const modes = process.argv.slice(2);
  for (const mode of modes.length ? modes : ['native', 'temporal-self-hosted']) await qualify(mode);
}
