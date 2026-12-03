import crypto from "node:crypto";
import type { LocalAgentToolService } from "../../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import type { ConnectedDeviceActionInvokeRequest } from "../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { ConnectedDeviceCommandTransport } from "../../application/ports/services/ConnectedDeviceCommandTransport.js";
import type { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import type { ConnectedDeviceCommand, ConnectedDevicePermissionCategory } from "../../domain/entities/ConnectedDevice.js";

export class WebSocketConnectedDeviceTransport implements ConnectedDeviceCommandTransport {
  readonly transport = "local_agent_websocket" as const;

  constructor(
    private readonly getLocalAgentToolService: () => LocalAgentToolService,
    private readonly getAppService?: () => ConnectedDeviceAppService,
  ) {}

  async invoke<T = unknown>(userId: string, request: ConnectedDeviceActionInvokeRequest): Promise<T> {
    if (!request.deviceId) {
      return this.getLocalAgentToolService().invokeWebSocket<T>(userId, request);
    }
    if (!this.getAppService) {
      throw new Error("Connected-device application service is required for targeted WebSocket commands");
    }

    const appService = this.getAppService();
    const commandId = this.resolveCommandId(userId, request.deviceId, request.idempotencyKey);
    const command = await appService.enqueueCommand(userId, {
      commandId,
      deviceId: request.deviceId,
      action: request.action,
      payload: request.payload,
      requiredPermission: (request.requiredPermission ?? "write") as ConnectedDevicePermissionCategory,
      timeoutMs: request.timeoutMs,
      idempotencyKey: request.idempotencyKey,
    });

    if (this.isTerminal(command)) return this.resolveTerminal<T>(command);

    try {
      const result = await this.getLocalAgentToolService().invokeWebSocket<T>(userId, {
        ...request,
        idempotencyKey: command.id,
      });
      await appService.completeDirectCommand(userId, {
        deviceId: request.deviceId,
        commandId: command.id,
        status: "succeeded",
        resultPayload: result,
      });
      return result;
    } catch (error: unknown) {
      const status = this.isUncertainFailure(error) ? "outcome_unknown" : "failed";
      await appService.completeDirectCommand(userId, {
        deviceId: request.deviceId,
        commandId: command.id,
        status,
        lastError: error instanceof Error ? error.message : "Connected-device command failed",
      });
      throw error;
    }
  }

  private resolveCommandId(userId: string, deviceId: string, idempotencyKey?: string): string {
    if (!idempotencyKey) return crypto.randomUUID();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return idempotencyKey.toLowerCase();
    }
    const bytes = Buffer.from(crypto.createHash("sha256")
      .update(`${userId}\u0000${deviceId}\u0000${idempotencyKey}`)
      .digest()
      .subarray(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  private isTerminal(command: ConnectedDeviceCommand): boolean {
    return ["succeeded", "failed", "expired", "canceled", "outcome_unknown"].includes(command.status);
  }

  private resolveTerminal<T>(command: ConnectedDeviceCommand): T {
    if (command.status === "succeeded") return command.resultPayload as T;
    const statusCode = command.status === "expired" ? 504 : 502;
    throw new AppError(statusCode, command.lastError ?? `Connected-device command ${command.status}`, {
      code: terminalCommandErrorCode(command.status),
    });
  }

  private isUncertainFailure(error: unknown): boolean {
    if (!(error instanceof Error)) return true;
    if (error.name === "AbortError" || error.name === "TimeoutError") return true;
    const message = error.message.toLowerCase();
    return message.includes("outcome_unknown")
      || message.includes("timed out")
      || message.includes("timeout")
      || message.includes("not connected")
      || message.includes("connection closed")
      || message.includes("socket closed");
  }
}

function terminalCommandErrorCode(status: ConnectedDeviceCommand["status"]): string {
  if (status === "outcome_unknown") return "connected_device_command_outcome_unknown";
  if (status === "expired") return "connected_device_device_command_timeout";
  return "connected_device_device_command_failed";
}
