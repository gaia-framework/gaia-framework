import { ConnectedDevicePermissionCategory } from "../../../domain/entities/ConnectedDevice.js";

export interface ConnectedDeviceRuleActionInvokeRequest {
  action: string;
  payload?: unknown;
  timeoutMs?: number;
  deviceId: string;
  requiredPermission: ConnectedDevicePermissionCategory;
  idempotencyKey?: string;
}

export interface ConnectedDeviceRuleActionInvoker {
  invoke<T = unknown>(userId: string, request: ConnectedDeviceRuleActionInvokeRequest): Promise<T>;
}
