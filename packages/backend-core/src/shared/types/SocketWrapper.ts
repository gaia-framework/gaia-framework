/** Registered only by the physical owner for a matched in-flight wheel and journal read. */
export interface WorkspaceWheelReplyPair {
  readonly wheelId: string;
  readonly readId: string;
  readonly requestHash: string;
  isCurrent(requirePendingWheel: boolean): boolean;
}

export interface SocketWrapper {
  /** Trusted connection lifetime; never supplied by a client message. */
  abortSignal?: AbortSignal;
  connectionId: string;
  connectedDeviceConnectionId?: string;
  conversationId?: string;
  deviceId?: string;
  platform?: string;
  userId: string;
  actorServiceUserId?: string;
  actorApiKeyId?: string;
  botServiceUserId?: string;
  botApiKeyId?: string;
  sessionId?: string;
  ownerGeneration?: number;
  route: string;
  runId?: string;
  /** Set only from the credential-verified durable workspace record, never message claims. */
  readonly workspaceGeneration?: number;
  readonly workspaceParentRunId?: string;
  /** Set by the socket owner after private GUI transport authentication. */
  readonly workspacePrivateGui?: true;
  expectWheelReceiptReplies?(pair: WorkspaceWheelReplyPair): (() => void) | undefined;
  send(message: string): void;
  assertAuthorized?: () => Promise<void>;
  on(event: string, callback: (...args: any[]) => void): void;
  close(code?: number, reason?: string): void;
}
