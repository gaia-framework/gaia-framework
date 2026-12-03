import { ConnectedDeviceAuditPermissionCategory } from "./ConnectedDeviceActionAuditService.js";

export interface ConnectedDeviceActionInvokeRequest {
  action: string;
  payload?: unknown;
  timeoutMs?: number;
  deviceId?: string;
  sessionId?: string;
  requiredPermission?: ConnectedDeviceAuditPermissionCategory;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface ConnectedDeviceActionsService {
  invoke<T = unknown>(userId: string, request: ConnectedDeviceActionInvokeRequest): Promise<T>;
}
