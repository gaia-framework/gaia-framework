import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DeviceCommandJournal } from "./DeviceCommandJournal.js";

test("claims once and returns the stored terminal result", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-command-journal-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const journal = new DeviceCommandJournal({ storageDirectory: directory });
  const hash = "a".repeat(64);
  assert.deepEqual(journal.claim("command-1", hash), { status: "claimed" });
  assert.deepEqual(journal.claim("command-1", hash), { status: "outcome_unknown" });
  const response = { id: "command-1", action: "lights_turn_on", success: true, payload: { on: true } };
  journal.complete("command-1", hash, response);
  assert.deepEqual(journal.claim("command-1", hash), { status: "terminal", response });
  assert.deepEqual(journal.claim("command-1", "b".repeat(64)), { status: "conflict" });
});

test("persists a cancellation tombstone before command delivery and never executes it", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-command-journal-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const hash = "c".repeat(64);
  const first = new DeviceCommandJournal({ storageDirectory: directory });

  assert.deepEqual(first.cancel("command-canceled", hash), { status: "applied" });
  assert.deepEqual(first.cancel("command-canceled", hash), { status: "already_terminal" });
  assert.deepEqual(first.cancel("command-canceled", "d".repeat(64)), { status: "conflict" });
  assert.deepEqual(first.claim("command-canceled", hash), {
    status: "terminal",
    response: { id: "command-canceled", action: "command_canceled", success: false, error: "Command was canceled before completion" },
  });

  const recovered = new DeviceCommandJournal({ storageDirectory: directory });
  const terminal = {
    status: "terminal" as const,
    response: { id: "command-canceled", action: "command_canceled", success: false, error: "Command was canceled before completion" },
  };
  assert.deepEqual(recovered.claim("command-canceled", hash), terminal);
  const ignored = { id: "command-canceled", action: "lights_turn_on", success: true };
  recovered.complete("command-canceled", hash, ignored);
  assert.deepEqual(recovered.claim("command-canceled", hash), terminal);
});
