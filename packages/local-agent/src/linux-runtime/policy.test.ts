import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadLinuxAgentPolicy, parseLinuxAgentPolicy, validateLinuxAgentInstance } from "./policy.js";

function validPolicy(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    executionIdentity: "desktop_user",
    allowedRoots: ["/home/gaia/lab"],
    workingDirectory: "/home/gaia/lab",
    permissions: { read: true, write: true, shell: true, gui: true },
    ...overrides,
  };
}

test("parses a strict desktop-user policy with bounded shell defaults", () => {
  const policy = parseLinuxAgentPolicy(validPolicy({ shell: {} }));
  assert.equal(policy.executionIdentity, "desktop_user");
  assert.deepEqual(policy.shell, {
    executable: "/bin/sh",
    timeoutMs: 120_000,
    maximumCommandLength: 8_192,
    maximumOutputBytes: 1024 * 1024,
    environmentAllowlist: [],
  });
});

test("rejects unknown fields, relative roots, and working directories outside roots", () => {
  assert.throws(() => parseLinuxAgentPolicy(validPolicy({ unexpected: true })), /unknown field/);
  assert.throws(() => parseLinuxAgentPolicy(validPolicy({ allowedRoots: ["relative"] })), /absolute path/);
  assert.throws(() => parseLinuxAgentPolicy(validPolicy({ workingDirectory: "/tmp" })), /inside one of allowedRoots/);
});

test("requires dedicated UID and permits wildcard roots only by itself", () => {
  assert.throws(
    () => parseLinuxAgentPolicy(validPolicy({ executionIdentity: "dedicated_user" })),
    /requires expectedUid/,
  );
  const dedicated = parseLinuxAgentPolicy(validPolicy({
    executionIdentity: "dedicated_user",
    expectedUid: 991,
    allowedRoots: ["*"],
    workingDirectory: "/srv/gaia",
  }));
  assert.equal(dedicated.expectedUid, 991);
  assert.throws(
    () => parseLinuxAgentPolicy(validPolicy({ allowedRoots: ["*", "/tmp"] })),
    /wildcard allowed root must be used alone/,
  );
});

test("prefers the new policy directory, respects explicit paths and reads legacy policies", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-linux-policy-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, ".config", "gaia", "linux-agent");
  fs.mkdirSync(directory, { recursive: true });
  const configPath = path.join(directory, "kali-pi.json");
  fs.writeFileSync(configPath, JSON.stringify(validPolicy()));
  const loaded = loadLinuxAgentPolicy({ instance: "kali-pi", homeDirectory: home, env: {} });
  assert.equal(loaded.configPath, configPath);
  assert.equal(loaded.policy.executionIdentity, "desktop_user");
  const next = path.join(home, ".gaia", "linux-agent", "kali-pi.json");
  fs.mkdirSync(path.dirname(next), { recursive: true });
  fs.writeFileSync(next, JSON.stringify(validPolicy()));
  assert.equal(loadLinuxAgentPolicy({ instance: "kali-pi", homeDirectory: home, env: {} }).configPath, next);
  assert.equal(loadLinuxAgentPolicy({ configPath, homeDirectory: home }).configPath, configPath);
});

test("validates filename-safe instance names", () => {
  assert.equal(validateLinuxAgentInstance("kali-pi-root"), "kali-pi-root");
  assert.throws(() => validateLinuxAgentInstance("../root"), /filename-safe/);
});
