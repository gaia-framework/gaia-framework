import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureSubagentCampaignFailure, sanitizedSubagentWorkerTail } from '../../subagents/support/diagnostics/SubagentCampaignDiagnostics.ts';

describe('Bounded pre-cleanup deployment failure evidence', () => {
  it('retains canonical state and provider timing while excluding payloads and raw worker text', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-subagent-integration-'));
    const runId = randomUUID();

    try {
      await writeFile(join(directory, `parallel-enter-${runId}.json`), JSON.stringify({
        runId,
        workerId: 'worker-1',
        pid: 42,
        enteredAt: '2026-10-21T20:00:00.000Z',
        prompt: 'private-provider-text'
      }));
      await captureSubagentCampaignFailure({
        directory,
        runIds: new Set([runId]),
        workerTail: 'Synthetic execution failure: private-provider-text\n at run (C:/private-path/Module.ts:12:3)',
        readMetadata: async () => ({
          at: '2026-10-21T20:00:01.000Z',
          leaseDurationMs: 60_000,
          recoveryIntervalMs: 30_000,
          runtime: {
            deploymentMode: 'distributed',
            processRole: 'worker',
            databaseType: 'pg',
            queueProvider: 'bullmq',
            recoveryEnabled: true,
            workspaceEnabled: false,
            durableWorkspaceEnabled: false
          },
          run: { id: runId, status: 'running', privateInput: 'private-provider-text' },
          lease: { ownerId: 'worker-1', expiresAt: 1234 },
          checkpoint: {
            kind: 'subagent_join',
            status: 'executing',
            durableExecution: true,
            toolOutcomes: [],
            continuationDelta: 'private-provider-text'
          },
          root: { activeCount: 100 },
          jobs: []
        })
      });
      const evidence = await readFile(join(directory, 'deployment-failure.json'), 'utf8');

      assert.doesNotMatch(evidence, /private|prompt|continuationDelta/);
      const value = JSON.parse(evidence);

      assert.equal(value.runs[0].run.status, 'running');
      assert.equal(value.runs[0].lease.expiresAt, 1234);
      assert.equal(value.runs[0].markers[0].enteredAt, '2026-10-21T20:00:00.000Z');
      assert.deepEqual(value.workerTail, ['Synthetic execution failure', 'Module.ts:12:3']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects excessive or noncanonical IDs before I/O and bounds safe log frames', async () => {
    const readMetadata = async () => {
      throw new Error('Must not inspect');
    };

    for (const runIds of [new Set(['unsafe']), new Set(Array.from({ length: 113 }, () => randomUUID()))])
      await assert.rejects(captureSubagentCampaignFailure({ directory: '', runIds, workerTail: '', readMetadata }));

    assert.equal(sanitizedSubagentWorkerTail(Array.from({ length: 50 }, () => ' at run (/private/Module.ts:1:2)').join('\n')).length, 32);
  });
});
