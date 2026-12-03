import { inject, injectable } from "inversify";
import sharp from 'sharp';
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import { WebsocketCommand } from "../../base/commands/WebsocketCommand.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { ToolInvocationCoordinator } from "../../../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { ToolExecutionFailure } from "../../../../core/infrastructure/ai/tools/executors/ToolExecutionFailure.js";

@injectable()
export class WebsocketLocalAgentResponseCommand implements WebsocketCommand {
  public readonly prefix = 'agentResponse';

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolInvocationCoordinator) private readonly coordinator: ToolInvocationCoordinator,
  ) {}

  async execute(context: WebSocketHandlerContext) {
    const messageFromClient = context.message.data;
    if (!messageFromClient?.id) return;

    this.loggerService.debug("Received correlated local-agent response", {
      succeeded: messageFromClient.success !== false
        && messageFromClient.error == null,
    });
    const ok = messageFromClient.success !== false && messageFromClient.error == null;
    this.coordinator.settle(
      messageFromClient.id,
      ok,
      ok ? messageFromClient.payload : connectedDeviceToolFailure(messageFromClient.error),
      'connected-device',
    );
  }

  async getDimensionsFromBase64(buffer: Buffer) {
    const metadata = await sharp(buffer).metadata();
    return { width: metadata.width, height: metadata.height };
  }
}

function connectedDeviceToolFailure(error: unknown): unknown {
  if (error === "camera_busy_streaming") {
    return new ToolExecutionFailure(
      "camera_busy_streaming",
      false,
      "not_executed",
      "The camera is busy with an active live stream.",
    );
  }
  return error || "Unknown local agent error";
}
