import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { SocketAuthorizationError } from '../../../../shared/types/SocketAuthorizationError.js';
import { WorkspaceRunAuthenticationError } from '../../../../modules/workspaces/domain/errors/WorkspaceRunAuthenticationError.js';
import type { RoutedWorkspaceExpectation } from '../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';

export async function assertWorkspaceSocketAuthorized(service: Pick<WorkspaceRunAppService, 'verifyRunTokenAndGetRun'>,
  token: string, expected?: Partial<RoutedWorkspaceExpectation>): Promise<void> {
  try {
    const run = await service.verifyRunTokenAndGetRun(token, 'standard-socket');
    if (expected && (run.id !== expected.workspaceId || run.userId !== expected.userId
      || run.generation !== expected.generation || run.parentRunId !== expected.parentRunId || !run.durable)) {
      throw new WorkspaceRunAuthenticationError('Workspace socket binding changed');
    }
  } catch (error) {
    throw new SocketAuthorizationError(error instanceof WorkspaceRunAuthenticationError ? 'rejected' : 'unavailable', { cause: error });
  }
}
