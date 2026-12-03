import assert from "node:assert/strict";
import test from "node:test";
import { validateLinuxExecutionIdentity } from "./identity.js";
import type { LinuxAgentPolicy } from "./types.js";

function policy(executionIdentity: LinuxAgentPolicy["executionIdentity"], expectedUid?: number): LinuxAgentPolicy {
  return {
    version: 1,
    executionIdentity,
    ...(expectedUid === undefined ? {} : { expectedUid }),
    allowedRoots: ["/srv/gaia"],
    workingDirectory: "/srv/gaia",
    permissions: { read: true, write: true, shell: true, gui: false },
  };
}

test("enforces desktop, dedicated, and privileged effective identities", () => {
  assert.equal(validateLinuxExecutionIdentity(policy("desktop_user"), { platform: "linux", effectiveUid: 1000 }).effectiveUserClass, "non_root");
  assert.throws(() => validateLinuxExecutionIdentity(policy("desktop_user"), { platform: "linux", effectiveUid: 0 }), /must not run as root/);
  assert.equal(validateLinuxExecutionIdentity(policy("dedicated_user", 991), { platform: "linux", effectiveUid: 991 }).uid, 991);
  assert.throws(() => validateLinuxExecutionIdentity(policy("dedicated_user", 991), { platform: "linux", effectiveUid: 1000 }), /requires effective UID 991/);
  assert.equal(validateLinuxExecutionIdentity(policy("privileged"), { platform: "linux", effectiveUid: 0 }).effectiveUserClass, "root");
  assert.throws(() => validateLinuxExecutionIdentity(policy("privileged"), { platform: "linux", effectiveUid: 1000 }), /effective UID 0/);
});

test("rejects non-Linux hosts", () => {
  assert.throws(() => validateLinuxExecutionIdentity(policy("desktop_user"), { platform: "win32", effectiveUid: 1000 }), /only on Linux/);
});
