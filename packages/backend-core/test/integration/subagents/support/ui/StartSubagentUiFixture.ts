import assert from 'node:assert/strict';
import { chmod, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { startSubagentBackendFixture } from '../backend/SubagentBackendFixture.ts';
import { liveUiFrontend, startLiveVoiceUiFixture } from './SubagentLiveVoiceUiFixture.ts';
import { longWorkerFrontend, startLongWorkerUiFixture } from './SubagentLongWorkerUiFixture.ts';
import type { SubagentLiveVoiceProfile } from '../providers/SubagentLiveProviderConfiguration.ts';
import { prepareRetainedProgressClient, retainedProgressFrontend } from './SubagentRetainedUiFixture.ts';

export function readUiVoiceMediaProfile(args: string[], liveReady: boolean): SubagentLiveVoiceProfile {
  const index = args.indexOf('--voice-media-profile');

  if (index < 0) return 'legacy-ws';

  assert(liveReady && index === args.lastIndexOf('--voice-media-profile'), 'Select one profile for the Live readiness fixture');
  const profile = args[index + 1];

  assert(profile === 'legacy-ws' || profile === 'voice-ws', 'Select legacy-ws or voice-ws');

  return profile;
}

export async function writePrivateUiMetadata(path: string, content: string): Promise<void> {
  const metadata = await open(path, 'w', 0o600);

  try {
    // open's mode only applies to creation. Restrict an existing POSIX file
    // before placing credentials in it as well.
    if (process.platform !== 'win32') await metadata.chmod(0o600);

    await metadata.writeFile(content);
  } finally {
    await metadata.close();
  }
}

export async function applyUiFixtureCommand(command: string, fixture: { restart(): Promise<void> }): Promise<'keep' | 'close'> {
  if (command.trim() === 'close') return 'close';

  assert.equal(command.trim(), 'restart', 'Use restart or close');
  await fixture.restart();

  return 'keep';
}

async function waitForUiClose(fixture: { base: string; restart(): Promise<void> }, expiresAt: number): Promise<void> {
  const input = createInterface({ input: process.stdin, terminal: false });
  let pending = Promise.resolve();
  let closing = false;

  await new Promise<void>(done => {
    const enqueue = (command: string) => {
      pending = pending.then(async () => {
        if (closing) return;

        if (command.trim() === 'restart') assert(Date.now() + 300_000 < expiresAt, 'Fixture lifetime is ending');

        if (await applyUiFixtureCommand(command, fixture) === 'close') {
          closing = true;
          input.close();
          process.removeListener('SIGINT', stop);
          process.removeListener('SIGTERM', stop);
          done();
        } else {
          process.stdout.write(`Owned fixture restarted: ${fixture.base}\n`);
        }
      }).catch(() => {
        process.stderr.write('Fixture command failed. Use restart or close; lifetime is unchanged.\n');
      });
    };
    const stop = () => enqueue('close');

    input.on('line', enqueue);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  process.stdin.pause();
}

// Synthetic acceptance by default. Vendor readiness modes stop before any
// connection, audio, or model request.
async function runUiFixture(): Promise<void> {
  const liveReady = process.argv.includes('--live-ready');
  const longReady = process.argv.includes('--long-worker-ready');
  const thirdPendingChild = process.argv.includes('--third-pending-child');
  const retainedProgress = process.argv.includes('--retained-progress');
  const voiceMediaProfile = readUiVoiceMediaProfile(process.argv, liveReady);

  assert([liveReady, longReady, retainedProgress, process.argv.includes('--voice-only')].filter(Boolean).length <= 1, 'Select one fixture mode');
  assert(!thirdPendingChild || process.argv.includes('--voice-only'), 'A third pending child requires the synthetic voice-only fixture');
  const prepared = await prepareVendorFixture(liveReady, longReady, voiceMediaProfile);
  const fixture = prepared?.fixture ?? await startSubagentBackendFixture({
    frontendBaseUrl: retainedProgress ? retainedProgressFrontend : 'http://127.0.0.1:5390',
    ...(thirdPendingChild ? { subagentPolicy: { maxConcurrent: 3 } } : {}),
  });
  const metadataDirectory = await mkdtemp(join(tmpdir(), 'gaia-subagent-ui-'));
  // On Windows, use the current user's TEMP directory and inherited user ACLs;
  // POSIX mode bits are not a Windows ACL security boundary.
  if (process.platform !== 'win32') await chmod(metadataDirectory, 0o700);

  const metadataPath = join(metadataDirectory, 'metadata.json');

  try {
    const clients: Array<Record<string, unknown>> = prepared?.clients ?? [];
    const syntheticClients = process.argv.includes('--voice-only') ? ['windows-live'] : ['windows', 'android', 'react', 'windows-live'];

    if (retainedProgress) clients.push(await prepareRetainedProgressClient(fixture));

    const selectedClients = prepared || retainedProgress ? [] : syntheticClients;

    for (const client of selectedClients) {
      clients.push(await prepareSyntheticClient(fixture, client, thirdPendingChild));
    }

    await writePrivateUiMetadata(metadataPath, JSON.stringify({
      base: fixture.base,
      credentials: fixture.credentials,
      clients,
      ...(prepared ? {
        frontend: prepared.frontend,
        liveReady,
        longReady,
        expiresAt: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()
      } : {})
    }, null, 2));
    process.stdout.write(`${prepared ? 'Provider readiness' : 'Synthetic UI'} fixture ready: ${fixture.base}\nPrivate metadata: ${metadataPath}\n`);
    process.stdout.write(prepared
      ? 'Selected providers configured; no provider inference or audio started. Await explicit acceptance start.\n'
      : retainedProgress ? 'The same retained worker completed two typed tasks and one saved Live task; inspect progress and three child Runs. No provider calls or audio.\n'
        : 'Keep the second child approval pending to retain parent authority while testing the first worker.\n');
    process.stdout.write('Send restart or close on stdin; SIGINT closes the owned fixture.\n');
    const lifetime = setTimeout(() => process.emit('SIGTERM'), 4 * 60 * 60 * 1000);

    await waitForUiClose(fixture, Date.now() + 4 * 60 * 60 * 1000);
    clearTimeout(lifetime);
  } finally {
    await fixture.close();
    assert.equal(dirname(resolve(metadataDirectory)), resolve(tmpdir()));
    assert(basename(metadataDirectory).startsWith('gaia-subagent-ui-'));
    await rm(metadataDirectory, { recursive: true, force: true });
  }
}

async function prepareVendorFixture(liveReady: boolean, longReady: boolean, profile: SubagentLiveVoiceProfile) {
  if (longReady) return { ...await startLongWorkerUiFixture(), frontend: longWorkerFrontend };

  if (liveReady) return { ...await startLiveVoiceUiFixture(profile), frontend: liveUiFrontend };

  return undefined;
}

type UiFixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;

async function prepareSyntheticClient(fixture: UiFixture, client: string, thirdPendingChild: boolean): Promise<Record<string, unknown>> {
  const model = 'subagent-fixture/approval';
  const conversation = await fixture.request('/conversations', {
    title: `Subagent approval acceptance: ${client}`, model, delegation: { enabled: true },
  });

  assert.equal(conversation.status, 200, JSON.stringify(conversation.value));
  const voice = client === 'windows-live' ? await fixture.admitVoiceRun(String(conversation.value.id), true) : undefined;
  const started = voice ? { status: 202, value: { runId: voice.runId } } : await fixture.request('/runs', {
    conversationId: conversation.value.id,
    model,
    tools: [{ name: 'approval_required_calculator' }, { name: 'approval_safe_context_lookup' }],
    content: [{ type: 'text', text: 'Fixture approval task for native UI acceptance.' }],
    providerStreamingEnabled: true,
  });

  assert.equal(started.status, 202, JSON.stringify(started.value));
  const runId = String(started.value.runId);
  let workers = await waitForSyntheticApprovals(fixture, runId, 2);

  if (thirdPendingChild) {
    const spawned = await fixture.request(`/runs/${runId}/subagents`, {
      name: 'Approval checker', task: 'Fixture approval gamma initial task',
    }, 'POST', { 'Idempotency-Key': `native-saved-third-${runId}` });

    assert.equal(spawned.status, 201, 'The synthetic saved call must admit its third pending child');
    workers = await waitForSyntheticApprovals(fixture, runId, 3);
  }

  const children = await Promise.all(workers.map(async worker => {
    const recovery = await fixture.request(`/runs/${worker.latestRunId}/recovery`);

    return {
      workerId: worker.id,
      task: worker.task,
      runId: worker.latestRunId,
      conversationId: worker.conversationId,
      approvalRequestId: (recovery.value.pendingApproval as Record<string, unknown>).approvalRequestId
    };
  }));

  if (voice) {
    const saved = await fixture.request(`/voice/sessions/${voice.sessionId}`);

    assert.equal(saved.status, 200, JSON.stringify(saved.value));
    const tasks = saved.value.tasks as Array<Record<string, unknown>>;

    assert(tasks.some(task => task.taskId === voice.taskId && task.runId === runId));
  }

  return {
    client,
    conversationId: conversation.value.id,
    parentRunId: runId,
    children,
    ...(voice ? {
      sessionId: voice.sessionId,
      taskId: voice.taskId,
      evidence: 'synthetic voice service admission and real API; no voice provider or audio'
    } : {})
  };
}

async function waitForSyntheticApprovals(fixture: UiFixture, runId: string, expectedCount: number): Promise<Array<Record<string, unknown>>> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;

    if (workers.length === expectedCount) {
      const states = await Promise.all(workers.map(worker => fixture.request(`/runs/${worker.latestRunId}`)));

      if (states.every(reply => reply.value.statusDetail === 'waiting_for_approval')) return workers;
    }

    assert(attempt < 199, fixture.diagnostics());
    await delay(100);
  }

  throw new Error('Synthetic approval wait exhausted');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await runUiFixture();
