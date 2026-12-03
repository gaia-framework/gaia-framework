export interface ActionRequest<TPayload = unknown> {
  id: string;
  action: string;
  payload?: TPayload;
}

export interface ActionResponse<TPayload = unknown> {
  id: string;
  action: string;
  success: boolean;
  payload?: TPayload;
  error?: string;
}

export interface ActionPermissions {
  read?: boolean;
  write?: boolean;
  shell?: boolean;
  gui?: boolean;
}

export interface ShellExecutionPolicy {
  executable?: string;
  /** Null explicitly disables the timer for externally managed durable commands. */
  timeoutMs?: number | null;
  maximumCommandLength?: number;
  maximumOutputBytes?: number;
  environmentAllowlist?: string[];
}

export interface ActionEnvironment {
  rootDir: string;
  allowedRoots?: string[];
  workingDirectory?: string;
  currentDir?: string;
  permissions?: ActionPermissions;
  shell?: ShellExecutionPolicy;
  abortSignal?: AbortSignal;
  onShellOutput?: (stream: 'stdout' | 'stderr', chunk: Uint8Array) => void;
  [key: string]: any;
}

export interface ActionContext {
  sendResp: (resp: ActionResponse) => void;
  env: ActionEnvironment;
  messageId: string;
  action: string;
  artifacts?: ActionArtifactPublisher;
}

export interface PublishActionArtifactInput {
  purpose: string;
  contentType: string;
  data: Uint8Array | AsyncIterable<Uint8Array>;
  size: number;
  sha256: string;
  parent?: { type: "command" | "event"; id: string };
  signal?: AbortSignal;
}

export interface PublishedActionArtifact {
  mediaId: string;
  contentType: string;
  size: number;
}

export interface ActionArtifactPublisher {
  publish(input: PublishActionArtifactInput): Promise<PublishedActionArtifact>;
}
