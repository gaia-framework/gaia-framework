export interface ConnectedDeviceInvocationSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly deviceId?: string;
  readonly conversationId?: string;
  readonly label?: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly expiresAt?: Date;
  readonly permissions: {
    readonly read: boolean;
    readonly write: boolean;
    readonly shell: boolean;
    readonly gui: boolean;
  };
  readonly supportedActions?: readonly string[];
  readonly actionAvailability?: readonly {
    readonly action: string;
    readonly status: "available" | "unavailable" | "degraded";
    readonly componentId?: string;
    readonly reason?: string;
    readonly updatedAt: string;
  }[];
}

export interface ConnectedDeviceSessionAuthority {
  createPendingInvocationSession(input: {
    sessionId: string;
    userId: string;
    deviceId?: string;
    conversationId?: string;
    label?: string;
    expiresAt: Date;
  }): Promise<ConnectedDeviceInvocationSession>;
  getInvocationSession(sessionId: string): Promise<ConnectedDeviceInvocationSession | null>;
  listInvocationSessions(userId: string): Promise<readonly ConnectedDeviceInvocationSession[]>;
  disconnectInvocationSession(sessionId: string, disconnectedAt: Date): Promise<void>;
  deleteInvocationSession(sessionId: string): Promise<void>;
  resolveInvocationSession(input: {
    userId: string;
    sessionId?: string;
    deviceId?: string;
    action: string;
  }): Promise<ConnectedDeviceInvocationSession | null>;
}
