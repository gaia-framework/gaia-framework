import assert from 'node:assert/strict';
import { copyWorkspaceExpectation, workspaceSocketResponseScope } from './workspaceSocketProvenance.js';
import { SocketAuthorizationError } from '../../types/SocketAuthorizationError.js';

describe('Workspace socket expectation boundaries', () => {
  it('preserves genuinely absent legacy expectation and legacy response scope', () => {
    assert.equal(copyWorkspaceExpectation(undefined), undefined);
    assert.equal(workspaceSocketResponseScope('workspace-runner'), 'workspace-runner');
  });

  for (const invalid of [null, false, '', [], {}, { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 0 },
    { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: '3' }]) {
    it(`refuses an explicit malformed expectation rather than falling back to legacy (${JSON.stringify(invalid)})`, () => {
      assert.throws(() => copyWorkspaceExpectation(invalid), SocketAuthorizationError);
    });
  }
});
