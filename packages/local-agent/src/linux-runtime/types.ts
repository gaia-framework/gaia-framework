import type { ShellExecutionPolicy } from "@gaia-framework/action-executor-core";

export type LinuxAgentExecutionIdentity =
  | "desktop_user"
  | "dedicated_user"
  | "privileged";

export interface LinuxAgentPolicy {
  version: 1;
  profile?: string;
  executionIdentity: LinuxAgentExecutionIdentity;
  expectedUid?: number;
  allowedRoots: readonly string[] | readonly ["*"];
  workingDirectory: string;
  permissions: {
    read: boolean;
    write: boolean;
    shell: boolean;
    gui: boolean;
  };
  shell?: ShellExecutionPolicy;
  display?: {
    backend: "auto" | "x11" | "wayland" | "headless";
  };
}

export interface LinuxRuntimeMetadata {
  name: "linux";
  instance: string;
  profile?: string;
  executionIdentity: LinuxAgentExecutionIdentity;
  effectiveUserClass: "non_root" | "root";
  displayBackend: "x11" | "wayland" | "headless";
}
