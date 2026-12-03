import assert from 'node:assert/strict';
import type { WorkspaceRunAppService } from '../../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import { trackSubagentFixtureWorkspaces } from '../../../integration/subagents/support/backend/SubagentWorkspaceCleanup.ts';

describe('Subagent fixture workspace cleanup', () => {
  it('finishes only workspaces started through this disposable fixture', async () => {
    const finished: string[] = [];
    const service: Pick<WorkspaceRunAppService, 'startRun' | 'finishRun'> = {
      startRun: async input => ({
        run: {
          id: `workspace-${input.parentRunId}`,
          userId: input.userId,
          runnerImage: input.runnerImage,
          runnerProvider: input.runnerProvider,
          status: 'running',
          createdAt: new Date(),
        }
      }),
      finishRun: async id => {
        finished.push(id);
      },
    };
    const cleanup = trackSubagentFixtureWorkspaces(service);

    await service.startRun({ userId: 'owner', parentRunId: 'child-one', runnerImage: 'fixture', runnerProvider: 'docker' });
    await service.startRun({ userId: 'owner', parentRunId: 'child-two', runnerImage: 'fixture', runnerProvider: 'docker' });
    await cleanup();
    assert.deepEqual(finished.sort(), ['workspace-child-one', 'workspace-child-two']);
  });

  it('does not hide a failed workspace cleanup', async () => {
    const service: Pick<WorkspaceRunAppService, 'startRun' | 'finishRun'> = {
      startRun: async input => ({
        run: {
          id: 'owned',
          userId: input.userId,
          runnerImage: input.runnerImage,
          runnerProvider: input.runnerProvider,
          status: 'running',
          createdAt: new Date(),
        }
      }),
      finishRun: async () => {
        throw new Error('Synthetic Docker failure');
      },
    };
    const cleanup = trackSubagentFixtureWorkspaces(service);

    await service.startRun({ userId: 'owner', runnerImage: 'fixture', runnerProvider: 'docker' });
    await assert.rejects(cleanup(), /Disposable workspace cleanup failed/);
  });
});
