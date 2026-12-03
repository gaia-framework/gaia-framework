import assert from 'node:assert/strict';
import sinon from 'sinon';
import { WorkspaceRunAppServiceImpl } from '../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceRunAuthenticationError } from '../../../../modules/workspaces/domain/errors/WorkspaceRunAuthenticationError.js';
import { SocketAuthorizationError } from '../../../../shared/types/SocketAuthorizationError.js';
import { assertWorkspaceSocketAuthorized } from './assertWorkspaceSocketAuthorized.js';

describe('Workspace socket authority failure classification', () => {
  it('keeps rejected credentials distinct from an unavailable authority store without exposing details', async () => {
    const service = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
    for (const [cause, reason] of [[new WorkspaceRunAuthenticationError('private credential'), 'rejected'],
      [new Error('private database host and query'), 'unavailable']] as const) {
      service.verifyRunTokenAndGetRun.rejects(cause);
      await assert.rejects(assertWorkspaceSocketAuthorized(service, 'private-token'), error => {
        assert(error instanceof SocketAuthorizationError);
        assert.equal(error.reason, reason);
        assert.equal(error.cause, cause);
        assert(!error.message.includes('private'));
        return true;
      });
    }
  });
});
