import type { LinuxAgentExecutionIdentity, LinuxAgentPolicy } from "./types.js";

export interface LinuxExecutionIdentityState {
  uid: number;
  effectiveUserClass: "non_root" | "root";
}

export function validateLinuxExecutionIdentity(
  policy: LinuxAgentPolicy,
  options: { platform?: NodeJS.Platform; effectiveUid?: number } = {},
): LinuxExecutionIdentityState {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") throw new Error("The linux runtime can start only on Linux");
  const uid = options.effectiveUid ?? process.geteuid?.();
  if (uid === undefined) throw new Error("The linux runtime could not determine its effective UID");

  assertExpectedIdentity(policy.executionIdentity, policy.expectedUid, uid);
  return { uid, effectiveUserClass: uid === 0 ? "root" : "non_root" };
}

function assertExpectedIdentity(
  executionIdentity: LinuxAgentExecutionIdentity,
  expectedUid: number | undefined,
  uid: number,
): void {
  if (executionIdentity === "privileged" && uid !== 0) {
    throw new Error("A privileged linux agent must run with effective UID 0");
  }
  if (executionIdentity === "desktop_user" && uid === 0) {
    throw new Error("A desktop_user linux agent must not run as root");
  }
  if (executionIdentity === "dedicated_user") {
    if (uid === 0) throw new Error("A dedicated_user linux agent must not run as root");
    if (uid !== expectedUid) throw new Error(`dedicated_user requires effective UID ${expectedUid}`);
  }
}
