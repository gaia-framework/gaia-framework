import 'reflect-metadata';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import createKnex from 'knex';
import type { CompactionFailureWorkerConfig } from './CompactionFailureWorker.ts';
import type { CompactionFaultProvider } from './CompactionFailureDriver.ts';
import type { CompactionFaultStage, FaultWireEvidence } from './CompactionFailureTransport.ts';
import { historyDigest } from './PortableRetentionStress.ts';

const suite = process.env.GAIA_COMPACTION_PROCESS_FAULTS === '1' ? describe : describe.skip;
const selected = process.env.GAIA_COMPACTION_FAULT_PROVIDER;
const providers: CompactionFaultProvider[] = selected === 'offline' ? ['offline-native', 'offline-portable']
  : selected === 'openai' || selected === 'google' || selected === 'anthropic' ? [selected] : [];

suite('Process failure inside provider compaction (opt-in, paid except offline)', function () {
  this.timeout(2_400_000);
  before(() => {
    assert(Number(process.versions.node.split('.')[0]) >= 24, 'Use the supported Node 24 runtime');
    assert(providers.length, 'Explicitly select offline, openai, google or anthropic');
  });
  for (const provider of providers) {
    it(`preserves ${provider} state across in-flight, pre-save and post-save process death`, async () => qualifyFaults(provider));
  }
});

interface WorkerMessage { kind: string; [key: string]: unknown }
interface Snapshot { state: { revision: number; rounds: number; compactions: number }; immutableSha256: string; planCount: number }

class FaultWorker {
  private readonly child: ChildProcess;
  private readonly messages: WorkerMessage[] = [];
  private exit?: { code: number | null; signal: NodeJS.Signals | null };

  constructor(config: CompactionFailureWorkerConfig) {
    this.child = fork(fileURLToPath(new URL('./CompactionFailureWorker.ts', import.meta.url)), [], {
      execPath: process.execPath, execArgv: ['--import', 'tsx'], windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env },
    });
    this.child.on('message', message => {
      if (message && typeof message === 'object' && 'kind' in message && typeof message.kind === 'string') {
        this.messages.push(message as WorkerMessage);
      }
    });
    this.child.on('exit', (code, signal) => { this.exit = { code, signal }; });
    this.child.send({ config });
  }

  start(): void { this.child.send('start-compaction'); }

  async wait(kind: string): Promise<WorkerMessage> {
    const previous = this.messages.find(message => message.kind === kind);
    if (previous) return previous;
    const failed = this.messages.find(message => message.kind === 'worker-failed');
    assert(!failed, failed ? JSON.stringify(failed) : undefined);
    assert(!this.exit, `Fault worker exited before ${kind}`);
    return new Promise((resolve, reject) => {
      const finish = (error?: Error, value?: WorkerMessage) => {
        clearTimeout(timer);
        this.child.off('message', message);
        this.child.off('exit', exited);
        if (error) reject(error);
        else resolve(value!);
      };
      const message = (value: unknown) => {
        if (!value || typeof value !== 'object' || !('kind' in value)) return;
        if (value.kind === kind) finish(undefined, value as WorkerMessage);
        else if (value.kind === 'worker-failed') finish(new Error(JSON.stringify(value)));
      };
      const exited = () => finish(new Error(`Fault worker exited before ${kind}`));
      const timer = setTimeout(() => finish(new Error(`Fault worker timed out waiting for ${kind}`)), 600_000);
      this.child.on('message', message);
      this.child.once('exit', exited);
    });
  }

  async complete(): Promise<void> {
    if (!this.exit) await once(this.child, 'exit');
    assert.equal(this.exit?.code, 0, 'The replacement worker must complete normally');
  }

  async kill(): Promise<void> {
    if (this.exit) return;
    const exited = once(this.child, 'exit');
    this.child.kill('SIGKILL');
    await exited;
  }
}

async function snapshot(file: string, runId: string): Promise<Snapshot> {
  const db = createKnex({ client: 'better-sqlite3', connection: { filename: file }, useNullAsDefault: true });
  try {
    const row = await db('run_continuations').where({ runId }).first();
    assert(row);
    const state = typeof row.state === 'string' ? JSON.parse(row.state) : row.state;
    const immutable = await db('fault_immutable_evidence').orderBy('kind');
    const plans = await db('fault_executed_plans');
    return { state, immutableSha256: historyDigest(immutable), planCount: plans.length };
  } finally {
    await db.destroy();
  }
}

async function qualifyFaults(provider: CompactionFaultProvider): Promise<void> {
  const attemptId = randomUUID();
  const directory = resolve('out/validation/compaction-process-failure', `${provider}-${attemptId}`);
  await mkdir(directory, { recursive: true });
  const wireFile = join(directory, 'wire.json');
  await writeFile(wireFile, JSON.stringify({ requests: [], paidInputBytes: 0 }));
  const base: CompactionFailureWorkerConfig = { provider, phase: 'seed', file: join(directory, 'seed.sqlite'), wireFile,
    runId: randomUUID(), key: randomBytes(32).toString('hex'), seed: randomUUID() };
  const stages: Record<string, unknown>[] = [];
  const evidence: Record<string, unknown> = { attemptId, provider, seed: base.seed, startedAt: new Date().toISOString(), passed: false,
    contextWindowTokens: 96_000, maximumCompactionRequests: 6, maximumContinuationRequests: 6, maximumCountRequests: 64,
    maximumPaidInputBytes: 12_000_000, maximumPortableSummaryOutputTokens: 32_768, ordinaryOutputTokens: 4096,
    nativeCompactionOutputLimitIsEnforced: false, retries: 0, stages,
    scope: 'real killed processes, compiled provider adapters and durable encrypted SQLite session; fixture approval/history/action evidence rows remain immutable; separate from full approval API qualification' };
  const persist = () => writeFile(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2));
  let active: FaultWorker | undefined;
  try {
    active = new FaultWorker(base);
    const seed = await active.wait('seed-complete');
    await active.complete();
    evidence.seedCanonicalWindowSha256 = seed.canonicalWindowSha256;
    evidence.seedWindow = seed;
    for (const stage of ['in-flight', 'response-complete-before-save', 'after-durable-save'] as CompactionFaultStage[]) {
      const file = join(directory, `${stage}.sqlite`);
      await copyFile(base.file, file);
      active = new FaultWorker({ ...base, file, phase: 'fault', stage });
      await active.wait('ready-to-compact');
      const before = await snapshot(file, base.runId);
      assert.equal(before.state.compactions, 1);
      assert.equal(before.state.rounds, 3);
      assert.equal(before.planCount, 0);
      active.start();
      const barrier = await active.wait('fault-barrier');
      assert.equal(barrier.stage, stage);
      await active.kill();
      const after = await snapshot(file, base.runId);
      assert.equal(after.immutableSha256, before.immutableSha256, 'Approval decision, original history and completed-action evidence must survive process death');
      assert.equal(after.planCount, 0, 'No continued tool may execute before recovery');
      assert.equal(after.state.rounds, 3);
      if (stage === 'after-durable-save') {
        assert.equal(after.state.compactions, 2);
        assert.equal(after.state.revision, before.state.revision + 1);
      } else assert.deepEqual(after.state, before.state, 'An incomplete compaction must preserve the exact prior encrypted checkpoint');
      const expectedHash = stage === 'after-durable-save' ? barrier.canonicalWindowSha256 : seed.canonicalWindowSha256;
      const priorWire = JSON.parse(await readFile(wireFile, 'utf8')) as FaultWireEvidence;
      const priorCompactions = priorWire.requests.filter(request => request.kind === 'compaction').length;
      active = new FaultWorker({ ...base, file, phase: 'resume' });
      const restored = await active.wait('restored');
      assert.equal(restored.canonicalWindowSha256, expectedHash, 'Recovery must restore exactly the latest durable provider window');
      assert.equal(restored.compactions, stage === 'after-durable-save' ? 2 : 1);
      assert.equal(restored.rounds, 3);
      const completed = await active.wait('resumed-complete');
      await active.complete();
      const final = await snapshot(file, base.runId);
      assert.equal(final.immutableSha256, before.immutableSha256);
      assert.equal(final.planCount, 1, 'Exactly one fresh pending plan may execute; completed actions must not replay');
      const wire = JSON.parse(await readFile(wireFile, 'utf8')) as FaultWireEvidence;
      assert.equal(wire.requests.filter(request => request.kind === 'compaction').length, priorCompactions,
        'A replacement must use the saved window instead of silently repeating the interrupted compaction');
      stages.push({ stage, barrier, before, after, restored, completed, passed: true });
      await persist();
    }
    evidence.passed = true;
  } catch (error) {
    evidence.failure = { name: error instanceof Error ? error.name : 'UnknownError',
      message: error instanceof Error ? error.message : 'Fault acceptance failed' };
    throw error;
  } finally {
    await active?.kill();
    evidence.completedAt = new Date().toISOString();
    evidence.wire = JSON.parse(await readFile(wireFile, 'utf8'));
    await persist();
    console.log(JSON.stringify({ provider, attemptId, passed: evidence.passed, evidenceDirectory: directory }));
  }
}
