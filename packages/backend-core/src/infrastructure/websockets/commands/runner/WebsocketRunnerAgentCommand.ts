import { injectable, inject } from "inversify";
import { WorkspaceTypes } from "../../../../modules/workspaces/infrastructure/di/types.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { ToolInvocationCoordinator } from "../../../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js";
import { WorkspaceRunAppService } from "../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import { isCompletedWorkspaceShellResponse, type WorkspaceShellCommandResult } from '../../../../shared/utils/workspaceCommandResult.js';
import { protectedWheelReply } from '../../../../shared/runtime/workspaces/workspaceWheelJournalProof.js';
import { workspaceSocketResponseScope } from '../../../../shared/runtime/workspaces/workspaceSocketProvenance.js';

@injectable()
export class WebsocketRunnerAgentCommand {
  public readonly prefix = 'runner';

  constructor(
    @inject(CoreTypes.ToolInvocationCoordinator) private readonly coordinator: ToolInvocationCoordinator,
    @inject(WorkspaceTypes.WorkspaceRunAppService) private readonly workspaceRunAppService: WorkspaceRunAppService
  ) { }

  async execute(context: WebSocketHandlerContext) {
    // Expect runner agent to send: { id, action, success, payload, error }
    const msg = context.message.data;
    if (!msg || !msg.id) return;
    const responseScope = workspaceSocketResponseScope('workspace-runner', context.socket);

    // A received shell failure is a definite process result, not a transport failure.
    const ok = msg.success !== false && msg.error == null;
    if (!ok && isCompletedWorkspaceShellResponse(msg)) {
      const result: WorkspaceShellCommandResult = { kind: 'workspace_shell_result', response: msg };
      this.coordinator.settle(msg.id, true, result, responseScope);
      return;
    }
    this.coordinator.settle(
      msg.id,
      ok,
      ok ? protectedWheelReply(msg, context.socket?.workspacePrivateGui ? context.socket.connectionId : undefined) : (msg.error || 'Unknown error'),
      responseScope,
    );
  }
}
