import assert from 'node:assert/strict';
import type { WorkspaceRunAppService } from '../../../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';

/** Track only workspaces created by this disposable backend, including failed live qualifications. */
export function trackSubagentFixtureWorkspaces(service: Pick<WorkspaceRunAppService, 'startRun' | 'finishRun'>): () => Promise<void> {
  const owned = new Set<string>();
  const start = service.startRun.bind(service);

  service.startRun = async input => {
    const result = await start(input);

    owned.add(result.run.id);

    return result;
  };

  return async () => {
    const results = await Promise.allSettled([...owned].map(id => service.finishRun(id)));

    assert(results.every(result => result.status === 'fulfilled'), 'Disposable workspace cleanup failed');
  };
}
