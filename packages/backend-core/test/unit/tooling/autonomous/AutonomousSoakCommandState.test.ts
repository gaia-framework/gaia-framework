import assert from 'node:assert/strict';
import { readCompletedSoakCommand } from '../../../acceptance/runs/AutonomousSoakCommandState.ts';
import { workspaceCommandHash } from '../../../../src/shared/utils/workspaceCommandIdentity.ts';
import { SOAK_DRIVER_PATH } from '../../../acceptance/runs/AutonomousSoakWorkload.ts';

describe('Autonomous soak command replacement gate', () => {
  const requestHash = workspaceCommandHash('exec', { command: `node ${SOAK_DRIVER_PATH}`, async: true });
  const completed = { version: 1, id: 'command-1', requestHash, status: 'completed',
    response: { id: 'command-1', action: 'exec', success: true, payload: { exitCode: 0, timedOut: false, cancelled: false } } };
  const inspect = (records: unknown[]) => async () => JSON.stringify(records);

  it('requires a completed journal result even when a workload finished marker exists', async () => {
    assert.equal(await readCompletedSoakCommand('runner', inspect([])), undefined);
    assert.equal(await readCompletedSoakCommand('runner', inspect([{ ...completed, status: 'started', response: undefined }])), undefined);
    assert.deepEqual(await readCompletedSoakCommand('runner', inspect([completed])), {
      commandId: 'command-1', requestHash, status: 'completed', exitCode: 0,
    });
  });

  it('rejects replay, mismatched commands, missing outcomes and unsuccessful shell completion', async () => {
    for (const records of [
      [completed, { ...completed, id: 'replayed-command' }],
      [{ ...completed, requestHash: workspaceCommandHash('exec', { command: `node ${SOAK_DRIVER_PATH}`, async: false }) }],
      [{ ...completed, response: undefined }],
      [{ ...completed, response: { ...completed.response, id: 'different-command' } }],
      [{ ...completed, response: { ...completed.response, payload: { ...completed.response.payload, exitCode: 1 } } }],
      [{ ...completed, response: { ...completed.response, payload: { ...completed.response.payload, cancelled: true } } }],
    ]) await assert.rejects(readCompletedSoakCommand('runner', inspect(records)));
  });

  it('reads only state-volume command records and returns no stdout, arguments or environment values', async () => {
    const result = await readCompletedSoakCommand('runner-1', async (args, source) => {
      assert.deepEqual(args, ['exec', '-i', 'runner-1', 'node', '--input-type=module', '-']);
      assert(source?.includes("join(process.env.WORKSPACE_STATE_DIR, 'commands')"));
      assert(source?.includes("createHash('sha256').update(record.id)"));
      assert(!source?.includes('response.payload.stdout'));
      return JSON.stringify([completed]);
    });
    assert.deepEqual(Object.keys(result!), ['commandId', 'requestHash', 'status', 'exitCode']);
  });
});
