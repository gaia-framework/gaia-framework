import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acquireLinuxAgentProcessLease } from "./lease.js";

test("allows distinct instances and prevents duplicate live instances", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-linux-lease-"));
  const first = acquireLinuxAgentProcessLease({ instance: "kali-pi", configDir });
  const second = acquireLinuxAgentProcessLease({ instance: "kali-pi-root", configDir });
  assert.throws(
    () => acquireLinuxAgentProcessLease({ instance: "kali-pi", configDir }),
    /already running/,
  );
  first.release();
  second.release();
  assert.equal(fs.existsSync(first.path), false);
  assert.equal(fs.existsSync(second.path), false);
});

test("reclaims a stale process lease", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-linux-lease-"));
  const directory = path.join(configDir, "linux");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "default.lock"), "2147483647\n");
  const lease = acquireLinuxAgentProcessLease({ instance: "default", configDir });
  assert.equal(fs.existsSync(lease.path), true);
  lease.release();
  assert.equal(fs.existsSync(lease.path), false);
});
