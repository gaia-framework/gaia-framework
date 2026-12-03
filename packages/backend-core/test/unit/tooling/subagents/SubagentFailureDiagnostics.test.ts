import assert from 'node:assert/strict';
import { subagentFailureLocations } from '../../../integration/subagents/support/diagnostics/SubagentFailureDiagnostics.ts';

describe('Sanitized live subagent fixture diagnostics', () => {
  it('retains source locations without error messages, paths or non-error causes', () => {
    const error = new Error('private provider response', { cause: 'private tool arguments' });

    error.stack = 'Error: private provider response\n at run (C:/private-owner/fixture/Module.ts:12:3)\n at unknown';

    const locations = subagentFailureLocations(error);

    assert.deepEqual(locations, [{ name: 'Error', frames: ['Module.ts:12:3'] }]);
    assert.doesNotMatch(JSON.stringify(locations), /private|provider|arguments/);
    assert.deepEqual(subagentFailureLocations('private response'), []);
  });

  it('bounds both cause depth and frame count, and rejects unsafe error names', () => {
    let error: Error | undefined;

    for (let index = 0; index < 6; index++) {
      error = new Error('private response', { cause: error });
      error.name = 'unsafe secret name';
      error.stack = `private response\n${Array.from({ length: 12 }, () => ' at run (/private/Module.js:1:2)').join('\n')}`;
    }

    const locations = subagentFailureLocations(error);

    assert.equal(locations.length, 4);
    assert(locations.every(item => item.name === 'Error' && item.frames.length === 8));
    assert.doesNotMatch(JSON.stringify(locations), /private|unsafe|secret/);
  });
});
