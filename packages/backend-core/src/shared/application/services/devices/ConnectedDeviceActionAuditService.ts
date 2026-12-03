export type ConnectedDeviceAuditPermissionCategory = "read" | "write" | "shell" | "gui";
export type ConnectedDeviceAuditStatus = "success" | "error" | "blocked" | "timeout";

export interface ConnectedDeviceActionAuditService {
  startActionAudit(input: {
    userId: string;
    sessionId?: string;
    deviceId?: string;
    runtimeKind?: "local_agent" | "embedded_http";
    action: string;
    permissionCategory: ConnectedDeviceAuditPermissionCategory;
    targetSummary?: string;
  }): Promise<{ id: string } | undefined>;
  completeActionAudit(auditId: string | undefined, status: ConnectedDeviceAuditStatus, error?: string): Promise<void>;
}
