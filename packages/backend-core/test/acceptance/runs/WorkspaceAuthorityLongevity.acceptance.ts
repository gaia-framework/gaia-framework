import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startAcceptanceRedis } from './AcceptanceRedis.ts';
import { startWorkspaceAuthorityHarness } from '../../integration/workspaces/WorkspaceAuthorityHarness.js';
import { recoverWorkspaceCommandResponse } from '../../../src/shared/runtime/workspaces/readWorkspaceCommandJournal.js';

assert.equal(process.env.GAIA_WORKSPACE_AUTHORITY_LONGEVITY, '1', 'Explicit model-free longevity opt-in required');
const durationMs = 2 * 60 * 60_000;
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const output = path.join(root, 'out/validation/workspace-authority-longevity-20261021.json');
const explicitFiles = [
  'packages/backend-core/src/shared/runtime/assertSocketAuthorized.ts',
  'packages/backend-core/src/shared/runtime/workspaces/readWorkspaceCommandJournal.ts',
  'packages/backend-core/src/shared/types/SocketAuthorizationError.ts',
  'packages/backend-core/src/infrastructure/routing/RedisRoutedSocketInvocationRouter.ts',
  'packages/backend-core/src/infrastructure/websockets/adapters/ws/WSAdapter.ts',
  'packages/backend-core/src/infrastructure/websockets/services/auth/assertWorkspaceSocketAuthorized.ts',
  'apps/workspace-executor/src/runtime/CommandJournal.ts',
  'apps/workspace-executor/src/runtime/WorkspaceCommandDispatcher.ts',
  'apps/workspace-executor/src/runtime/RunnerConnection.ts',
  'packages/backend-core/test/integration/workspaces/WorkspaceAuthorityHarness.ts',
  'packages/backend-core/test/integration/workspaces/WorkspaceAuthorityApi.fixture.ts',
  'packages/backend-core/test/acceptance/runs/WorkspaceAuthorityLongevity.acceptance.ts',
  'packages/backend-core/test/acceptance/runs/AcceptanceRedis.ts',
  'package.json', 'yarn.lock',
];
const runtimeFiles = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z',
  'packages/backend-core/src', 'apps/workspace-executor/src', 'packages/action-executor-core/src'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(file => file.endsWith('.ts'));
const files = [...new Set([...explicitFiles, ...runtimeFiles])].sort();
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const frozen: Array<{ file: string; sha256: string }> = [];
for (const file of files) frozen.push({ file, sha256: hash(await readFile(path.join(root, file))) });
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'This fixture forbids provider and non-loopback HTTP');
  return nativeFetch(input, init);
};
const evidence: Record<string, unknown> = { startedAt: new Date().toISOString(), pid: process.pid,
  scope: 'Model-free source fixture: production socket adapter, real SQLite authority/JWT/renewal, Redis routing, native API deaths, RunnerConnection, shell and durable journal. Not a full backend Run, PostgreSQL/BullMQ, paid model or production qualification.',
  durationMs, tokenSeconds: 3600, frozen, state: 'starting', vendorCalls: 0 };
async function save() {
  const temporary = `${output}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(evidence, null, 2) + '\n');
  await rename(temporary, output);
}
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
const watchdog = setTimeout(() => process.exit(1), durationMs + 15 * 60_000);
watchdog.unref();
const redis = await startAcceptanceRedis();
let harness: Awaited<ReturnType<typeof startWorkspaceAuthorityHarness>> | undefined;
try {
  // Cold source imports are part of native API startup; keep the paid journey's
  // unchanged 120-second readiness bound rather than the short fixture's 20s.
  harness = await startWorkspaceAuthorityHarness(redis.url, durationMs + 10 * 60_000, 3600, 120_000);
  evidence.directory = harness.directory;
  const script = `const fs=require('node:fs');const started=process.hrtime.bigint();const duration=Number(process.argv[2]);let ticks=0;const timer=setInterval(()=>{const elapsedMs=Number((process.hrtime.bigint()-started)/1000000n);const finished=elapsedMs>=duration;fs.writeFileSync('longevity-progress.json.tmp',JSON.stringify({pid:process.pid,elapsedMs,ticks:++ticks,finished}));fs.renameSync('longevity-progress.json.tmp','longevity-progress.json');if(finished)clearInterval(timer);},1000);`;
  await writeFile(path.join(harness.directory, 'long-task.cjs'), script);
  const workload = { command: `"${process.execPath}" long-task.cjs ${durationMs}`, async: true };
  await harness.caller.invoke({ targetId: 'workspace', action: 'exec', payload: workload,
    idempotencyKey: 'long-workload', replayOnReconnect: true, timeoutMs: 10_000 });
  const started = performance.now();
  evidence.workloadStartedAt = new Date().toISOString(); evidence.state = 'running';
  let ordinal = 0;
  let restarts = 0;
  let nextRestart = 15 * 60_000;
  let workloadPid: number | undefined;
  for (;;) {
    const elapsedMs = performance.now() - started;
    if (elapsedMs >= nextRestart) {
      evidence.phase = 'restarting_api'; evidence.apiRestartStartedAt = new Date().toISOString(); await save();
      await harness.restart(); restarts++; nextRestart += 15 * 60_000;
      evidence.phase = 'running';
    }
    const progress = JSON.parse(await readFile(path.join(harness.directory, 'longevity-progress.json'), 'utf8').catch(() => '{}'));
    if (progress.pid !== undefined) { workloadPid ??= progress.pid; assert.equal(progress.pid, workloadPid); }
    if (elapsedMs >= durationMs && progress.finished) break;
    const index = ordinal++;
    const payload = { command: `"${process.execPath}" append.cjs ${index}` };
    const request = { targetId: 'workspace', action: 'exec', payload, idempotencyKey: `effect-${index}`,
      replayOnReconnect: true, timeoutMs: 10_000 };
    let lock: Awaited<ReturnType<typeof harness.lockAuthority>> | undefined;
    if (index % 20 === 10) {
      await harness.dropNextReply();
      await assert.rejects(harness.caller.invoke({ ...request, timeoutMs: 600 }));
      // Establish that the effect completed before injecting a journal outage.
      // Locking authority before a 600ms dispatch would correctly prevent the
      // original command from starting, which is a different recovery scenario.
      assert.equal((await harness.journal.inspect(request.idempotencyKey)).status, 'completed');
      lock = await harness.lockAuthority(1500);
      const response = await recoverWorkspaceCommandResponse(harness.caller, 'workspace', request.idempotencyKey, 'exec', payload);
      assert.equal(response?.success, true);
    } else {
      lock = index % 6 === 0 ? await harness.lockAuthority(1500) : undefined;
      const result: { exitCode: number } = await harness.caller.invoke<{ exitCode: number }>(request);
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await harness.caller.invoke(request), result);
    }
    await lock?.released;
    const lines = await harness.effectLines();
    assert.deepEqual(lines, Array.from({ length: ordinal }, (_, index) => String(index)));
    evidence.elapsedMs = Math.round(performance.now() - started); evidence.commands = ordinal; evidence.nativeApiRestarts = restarts;
    evidence.renewals = harness.events.filter(event => event.kind === 'renewed'); evidence.workloadPid = workloadPid;
    await save(); await delay(30_000);
  }
  const deadline = Date.now() + 10_000;
  while ((await harness.journal.inspect('long-workload')).status !== 'completed') {
    assert(Date.now() < deadline); await delay(100);
  }
  const completed = await harness.journal.inspect('long-workload');
  assert.equal(completed.response?.success, true);
  const renewals = harness.events.filter(event => event.kind === 'renewed');
  assert(renewals.length >= 2 && renewals[1].at! - renewals[0].at! >= 45 * 60_000);
  assert(restarts >= 7 && performance.now() - started >= durationMs);
  assert.equal((await harness.authority()).generation, 1);
  assert.equal(hash(await readFile(path.join(harness.directory, 'long-task.cjs'))), hash(script));
  for (const entry of frozen) assert.equal(hash(await readFile(path.join(root, entry.file))), entry.sha256, entry.file);
  // Reply/claim caches have expired long ago; the executor journal must still prevent another effect.
  await harness.caller.invoke({ targetId: 'workspace', action: 'exec', payload: { command: `"${process.execPath}" append.cjs 0` },
    idempotencyKey: 'effect-0', replayOnReconnect: true, timeoutMs: 10_000 });
  assert.equal((await harness.effectLines()).length, ordinal);
  evidence.passed = true; evidence.elapsedMs = Math.round(performance.now() - started);
  evidence.renewals = renewals; evidence.nativeApiRestarts = restarts; evidence.state = 'passed';
} catch (error) {
  evidence.passed = false; evidence.state = 'failed';
  evidence.failure = error instanceof Error ? error.message : 'Unknown offline failure';
  process.exitCode = 1;
} finally {
  evidence.deliveryFailures = harness?.events.filter(event => event.kind === 'delivery-failure').slice(-1000) ?? [];
  evidence.apiLifecycleEvents = harness?.events.filter(event => ['api-launch', 'ready', 'connected'].includes(event.kind)) ?? [];
  const cleanup = await Promise.allSettled([harness?.stop(), redis.stop()]);
  evidence.finishedAt = new Date().toISOString();
  evidence.cleanup = { passed: cleanup.every(result => result.status === 'fulfilled'), scope: 'Owned socket API children and Redis only' };
  if (!cleanup.every(result => result.status === 'fulfilled')) { evidence.passed = false; evidence.state = 'failed'; process.exitCode = 1; }
  await save(); clearTimeout(watchdog);
}
