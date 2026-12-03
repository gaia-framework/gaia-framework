import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { WebsocketRunnerAgentCommand } from './WebsocketRunnerAgentCommand.js';
import { ToolInvocationCoordinator } from '../../../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { WorkspaceRunAppServiceImpl } from '../../../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import type { WebSocketHandlerContext } from '../../base/contexts/WebsocketHandlerContext.js';


describe('Runner process result classification', () => {
  it('drops nested workload signing keys and proof-shaped payloads, including on a private runner', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const handler = new WebsocketRunnerAgentCommand(coordinator, sinon.createStubInstance(WorkspaceRunAppServiceImpl));
    const socket = { route: 'runner', runId: 'workspace', userId: 'owner', workspaceParentRunId: 'run', workspacePrivateGui: true,
      workspaceGeneration: 1, connectionId: 'original' };
    const scope = JSON.stringify(['workspace-runner', 'workspace', 'owner', 1, 'original']);
    for (const [action, payload, expected] of [
      ['gui_scroll', { wheelJournalReceipt: { forged: true } }, undefined],
      ['command_status', { status: 'completed', wheelJournalVerifier: { forged: true } }, { status: 'completed' }],
    ] as const) {
      const result = coordinator.waitFor(action, 1000, scope);
      await handler.execute({ socket, message: { data: { id: action, action, success: true, payload } } } as unknown as WebSocketHandlerContext);
      assert.deepEqual(await result, expected);
    }
  });
  it('retains a received nonzero shell response without claiming its process succeeded', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const workspaces = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
    const handler = new WebsocketRunnerAgentCommand(coordinator, workspaces);
    const response = { id: 'red-tests', action: 'exec', success: false, error: 'Shell command exited with code 1',
      payload: { stdout: '2 failed tests', stderr: '', exitCode: 1, signal: null, timedOut: false, cancelled: false,
        stdoutTruncated: false, stderrTruncated: false } };
    const result = coordinator.waitFor(response.id, 1000, 'workspace-runner');
    await handler.execute({ message: { data: response } } as WebSocketHandlerContext);
    assert.deepEqual(await result, { kind: 'workspace_shell_result', response });
    assert.equal(response.success, false);
  });

  for (const response of [
    { id: 'unknown', action: 'exec', success: false, error: 'command_outcome_unknown' },
    { id: 'unknown', action: 'exec', success: false, payload: { exitCode: 1 }, error: 'malformed_result' },
    { id: 'unknown', action: 'write_file', success: false, error: 'write_failed' },
  ]) {
    it(`does not classify ${response.error} as a received completed shell result`, async () => {
      const coordinator = new ToolInvocationCoordinator();
      const handler = new WebsocketRunnerAgentCommand(coordinator, sinon.createStubInstance(WorkspaceRunAppServiceImpl));
      const result = coordinator.waitFor(response.id, 1000, 'workspace-runner');
      await handler.execute({ message: { data: response } } as WebSocketHandlerContext);
      await assert.rejects(result, { message: response.error });
    });
  }
});
