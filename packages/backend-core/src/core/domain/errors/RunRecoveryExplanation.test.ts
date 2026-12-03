import assert from 'node:assert/strict';
import { RunContextManagementError } from './RunContextManagementError.js';
import { runRecoveryExplanation, storedRunRecoveryExplanation } from './RunRecoveryExplanation.js';
import { RunRecoveryRequiredError } from './RunRecoveryRequiredError.js';

describe('Run recovery explanations', () => {
  it('explains unresolved workspace command recovery using fixed public text without inventing an effect or model answer', () => {
    const cause = new Error('private routing dependency failure');
    const error = new RunRecoveryRequiredError('workspace_command_unresolved', { cause });
    const failure = runRecoveryExplanation(error);
    assert.equal(failure.code, 'workspace_command_recovery_required');
    assert.equal(storedRunRecoveryExplanation(failure.code).message, failure.message);
    assert.match(failure.message, /executor journal/);
    assert.match(failure.message, /has not been automatically repeated/);
    assert(!failure.message.includes('private'));
    assert.equal(failure.retryable, false);
    assert.equal(error.cause, cause);
    assert.equal(runRecoveryExplanation({ reason: 'workspace_command_unresolved' }).code, 'run_recovery_required');
  });
  it('distinguishes an unreadable trusted continuation without claiming lost work or permission to replay', () => {
    const failure = runRecoveryExplanation(new RunContextManagementError('continuation_unavailable'));
    assert.equal(failure.code, 'run_continuation_unavailable');
    assert.equal(failure.retryable, false);
    assert.match(failure.message, /cannot safely resume/);
    assert.match(failure.message, /recorded work remain available/);
    assert.equal(storedRunRecoveryExplanation(failure.code).message, failure.message);
  });

  it('never returns untrusted messages or promotes a duck-typed reason into a specific diagnosis', () => {
    for (const code of ['run_recovery_required', 'context_management_failed', 'run_continuation_unavailable', '__proto__', undefined]) {
      const failure = runRecoveryExplanation({ code, reason: 'continuation_unavailable', message: 'secret provider body' });
      assert(!failure.message.includes('secret'));
      assert.equal(failure.retryable, false);
    }
    assert.equal(runRecoveryExplanation({ code: 'context_management_failed', reason: 'continuation_unavailable' }).code, 'context_management_failed');
  });
});
