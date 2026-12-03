import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { WorkspaceRunnerProviderService, WorkspaceRunnerStartResult } from '../../../../src/modules/workspaces/domain/ports/providers/WorkspaceRunnerProviderService.js';
import { assertLongevityWorkspaceRunnersGone, decodeLongevityWorkspaceRunners, observeLongevityWorkspaceStarts, readLongevityWorkspaceRunners } from '../../subagents/support/longevity/SubagentLongevityRunners.ts';

const workspaceId = '055ebd7d-1838-4f4b-bcc5-1995ec1b6195';
const otherId = '155ebd7d-1838-4f4b-bcc5-1995ec1b6195';
const runnerId = 'a'.repeat(64);
const receiptFile = 'longevity-workspace-runners.jsonl';
const args = {
  runId: workspaceId,
  runnerImage: 'controlled-image',
  runnerProvider: 'docker' as const,
  env: { SECRET: 'never-save-this' }
};

describe('Actual longevity workspace creation evidence', () => {
  it('records only the fulfilled actual result, persists across wrapper replacement and omits all arguments', async () => {
    await withDirectory(async directory => {
      let finish!: (value: Awaited<ReturnType<WorkspaceRunnerProviderService['startWorkspace']>>) => void;
      const first: Pick<WorkspaceRunnerProviderService, 'startWorkspace'> = {
        startWorkspace: () => new Promise<Awaited<ReturnType<WorkspaceRunnerProviderService['startWorkspace']>>>(resolve => {
          finish = resolve;
        })
      };

      observeLongevityWorkspaceStarts(first, directory);
      const pending = first.startWorkspace(args);

      await assert.rejects(readFile(join(directory, receiptFile)), { code: 'ENOENT' });
      const actual: WorkspaceRunnerStartResult = { runnerId, status: 'running', startedAt: new Date() };

      finish(actual);
      assert.equal(await pending, actual);
      const replacement: Pick<WorkspaceRunnerProviderService, 'startWorkspace'> = { startWorkspace: async () => ({ runnerId: 'b'.repeat(64), status: 'failed', startedAt: new Date() }) };

      observeLongevityWorkspaceStarts(replacement, directory);
      await replacement.startWorkspace(args);
      assert.deepEqual(await readLongevityWorkspaceRunners(directory), [{ workspaceId, runnerId }, { workspaceId, runnerId: 'b'.repeat(64) }]);
      assert.doesNotMatch(await readFile(join(directory, receiptFile), 'utf8'), /SECRET|never-save-this|controlled-image|env|status/);
    });
  });

  it('does not invent compute receipts for rejected or empty-ID responses', async () => {
    await withDirectory(async directory => {
      const rejected: Pick<WorkspaceRunnerProviderService, 'startWorkspace'> = {
        startWorkspace: async () => {
          throw new Error('actual rejection');
        }
      };

      observeLongevityWorkspaceStarts(rejected, directory);
      await assert.rejects(rejected.startWorkspace(args), /actual rejection/);
      const empty: Pick<WorkspaceRunnerProviderService, 'startWorkspace'> = { startWorkspace: async () => ({ runnerId: '', status: 'failed', startedAt: new Date() }) };

      observeLongevityWorkspaceStarts(empty, directory);
      await empty.startWorkspace(args);
      await assert.rejects(readFile(join(directory, receiptFile)), { code: 'ENOENT' });
    });
  });

  it('rejects malformed, partial, excessive or payload-bearing receipt bytes', async () => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');

    for (const value of [{ workspaceId, runnerId: '' }, { workspaceId: 'not-a-uuid', runnerId },
    { workspaceId, runnerId, secret: 'forbidden' }, { workspaceId, runnerId: 'a'.repeat(12) }])
      assert.throws(() => decodeLongevityWorkspaceRunners(encode(value)));

    for (const bytes of [Buffer.from('{}'), Buffer.from('\n'), Buffer.from([255, 10]), Buffer.alloc(65_537),
    Buffer.from((JSON.stringify({ workspaceId, runnerId }) + '\n').repeat(129))])
      assert.throws(() => decodeLongevityWorkspaceRunners(bytes));

    await withDirectory(async directory => {
      await writeFile(join(directory, receiptFile), Buffer.alloc(65_537));
      await assert.rejects(readLongevityWorkspaceRunners(directory), /byte bound/);
    });
  });

  it('checks every historical runner and exact owned container name after current rows clear their IDs', () => {
    const inventory = [{ id: workspaceId, priorRunnerId: null }];
    const observations = [{ workspaceId, runnerId }];

    assert.throws(() => assertLongevityWorkspaceRunnersGone(inventory, [], [], { workspaceId, runnerId }), /exact original/);
    assert.throws(() => assertLongevityWorkspaceRunnersGone(inventory, observations,
      [{ id: runnerId.slice(0, 12), name: 'stale-historical-container' }]), /Historical owned/);
    assert.throws(() => assertLongevityWorkspaceRunnersGone(inventory, observations,
      [{ id: 'c'.repeat(12), name: `gaia-workspace-${workspaceId}-2` }]), /unobserved creation/);
    assert.throws(() => assertLongevityWorkspaceRunnersGone(inventory, [{ workspaceId: otherId, runnerId }], []), /complete owned/);
    assert.throws(() => assertLongevityWorkspaceRunnersGone([...inventory, { id: otherId, priorRunnerId: null }],
      [...observations, { workspaceId: otherId, runnerId }], []), /different workspaces/);
    assert.deepEqual(assertLongevityWorkspaceRunnersGone(inventory, [...observations, ...observations],
      [{ id: 'c'.repeat(12), name: `gaia-workspace-${otherId}-2` }]), { observedRunnerIds: 1, verifiedRunnerIds: 1 });
    assert.deepEqual(assertLongevityWorkspaceRunnersGone([{ id: workspaceId, priorRunnerId: 'b'.repeat(64) }], observations, []),
      { observedRunnerIds: 1, verifiedRunnerIds: 2 });
  });
});

async function withDirectory(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-longevity-runners-unit-'));

  try {
    await run(directory);
  }
  finally {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
}
