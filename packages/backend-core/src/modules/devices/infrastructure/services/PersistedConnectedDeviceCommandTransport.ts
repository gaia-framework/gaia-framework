import type { ConnectedDeviceActionInvokeRequest } from "../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { ConnectedDeviceCommandTransport } from "../../application/ports/services/ConnectedDeviceCommandTransport.js";
import type { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import type { ConnectedDevicePermissionCategory, ConnectedDeviceTransport } from "../../domain/entities/ConnectedDevice.js";

export class PersistedConnectedDeviceCommandTransport implements ConnectedDeviceCommandTransport {
  constructor(
    readonly transport: Extract<ConnectedDeviceTransport, "embedded_http" | "mqtt">,
    private readonly getAppService: () => ConnectedDeviceAppService,
  ) {}

  async invoke<T = unknown>(userId: string, request: ConnectedDeviceActionInvokeRequest): Promise<T> {
    const target = await this.prepareTarget(userId, request);
    const { appService, deviceId, device, permissionCategory } = target;
    const timeoutMs = request.timeoutMs ?? 30_000;
    const audit = await appService.startActionAudit({
      userId,
      deviceId,
      runtimeKind: device.runtimeKind,
      action: request.action,
      permissionCategory,
      targetSummary: request.action,
    });
    let auditCompleted = false;

    try {
      const completed = await this.executeCommand(appService, userId, deviceId, request, permissionCategory, audit?.id, timeoutMs);
      if (completed.status === "succeeded") {
        await appService.completeActionAudit(audit?.id, "success");
        auditCompleted = true;
        return completed.resultPayload as T;
      }

      const message = completed.lastError ?? `Connected-device command ${completed.status}`;
      const timedOut = completed.status === "expired";
      await appService.completeActionAudit(audit?.id, timedOut ? "timeout" : "error", message);
      auditCompleted = true;
      throw new AppError(timedOut ? 504 : 502, message, {
        code: commandFailureCode(completed.status),
      });
    } catch (error: unknown) {
      if (audit?.id && !auditCompleted) {
        const message = error instanceof Error ? error.message : String(error);
        await appService.completeActionAudit(audit.id, message.toLowerCase().includes("timed") ? "timeout" : "error", message);
      }
      throw error;
    }
  }

  async cancel(input: { userId: string; deviceId: string; commandId: string }): Promise<void> {
    await this.getAppService().cancelCommand(input.userId, input.deviceId, input.commandId);
  }

  private async prepareTarget(userId: string, request: ConnectedDeviceActionInvokeRequest) {
    if (!request.deviceId) {
      throw new AppError(400, "Connected-device action requires a device target", {
        code: "connected_device_action_device_required",
      });
    }
    const appService = this.getAppService();
    const device = await appService.getDevice(userId, request.deviceId);
    if (device.transport !== this.transport) {
      throw new AppError(409, "Connected-device transport changed before dispatch", {
        code: "connected_device_transport_mismatch",
      });
    }
    const permissionCategory = (request.requiredPermission ?? "write") as ConnectedDevicePermissionCategory;
    this.assertPermissionSupported(permissionCategory);
    return { appService, deviceId: request.deviceId, device, permissionCategory };
  }

  private assertPermissionSupported(permissionCategory: ConnectedDevicePermissionCategory): void {
    const embeddedPermissionSupported = permissionCategory === "read" || permissionCategory === "write";
    if (this.transport === "embedded_http" && !embeddedPermissionSupported) {
      throw new AppError(400, "Embedded connected-device actions only support read/write permissions", {
        code: "connected_device_embedded_permission_not_supported",
      });
    }
  }

  private async executeCommand(
    appService: ConnectedDeviceAppService,
    userId: string,
    deviceId: string,
    request: ConnectedDeviceActionInvokeRequest,
    permissionCategory: ConnectedDevicePermissionCategory,
    actionAuditId: string | undefined,
    timeoutMs: number,
  ) {
    const command = await appService.enqueueCommand(userId, {
      deviceId,
      actionAuditId,
      action: request.action,
      payload: request.payload,
      requiredPermission: permissionCategory,
      timeoutMs,
      idempotencyKey: request.idempotencyKey,
    });
    const cancel = () => {
      appService.cancelCommand(userId, deviceId, command.id).catch(() => undefined);
    };
    if (request.signal?.aborted) cancel();
    request.signal?.addEventListener("abort", cancel, { once: true });
    try {
      const completed = await appService.waitForCommandResult(userId, command.id, timeoutMs);
      if (request.signal?.aborted) {
        throw request.signal.reason ?? Object.assign(new Error("Connected-device command canceled"), { name: "AbortError" });
      }
      return completed;
    } finally {
      request.signal?.removeEventListener("abort", cancel);
    }
  }
}

function commandFailureCode(status: string): string {
  if (status === "expired") return "connected_device_device_command_timeout";
  if (status === "outcome_unknown") return "connected_device_command_outcome_unknown";
  return "connected_device_device_command_failed";
}
