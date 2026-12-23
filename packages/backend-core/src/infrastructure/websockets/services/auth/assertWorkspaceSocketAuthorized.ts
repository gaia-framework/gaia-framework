import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { SocketAuthorizationError } from '../../../../shared/types/SocketAuthorizationError.js';
import { WorkspaceRunAuthenticationError } from '../../../../modules/workspaces/domain/errors/WorkspaceRunAuthenticationError.js';
import { workspaceRunnerGeneration } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { RoutedWorkspaceExpectation } from '../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';

export async function assertWorkspaceSocketAuthorized(service: Pick<WorkspaceRunAppService, 'verifyRunTokenAndGetRun'>,
  token: string, expected?: Partial<RoutedWorkspaceExpectation> & { durable: boolean }): Promise<void> {
  try {
    const run = await service.verifyRunTokenAndGetRun(token, 'standard-socket');
    if (expected && (run.id !== expected.workspaceId || run.userId !== expected.userId
      || workspaceRunnerGeneration(run) !== expected.generation || run.parentRunId !== expected.parentRunId
      || Boolean(run.durable) !== expected.durable)) {
      throw new WorkspaceRunAuthenticationError('Workspace socket binding changed');
    }
  } catch (error) {
    throw new SocketAuthorizationError(error instanceof WorkspaceRunAuthenticationError ? 'rejected' : 'unavailable', { cause: error });
  }
}
