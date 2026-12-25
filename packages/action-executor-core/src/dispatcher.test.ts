import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionExecutorCore } from "./dispatcher.js";
import { execCommand, readFile, writeFile } from "./actions/index.js";
import { safeWorkspacePath } from "./actions/paths.js";
import { ActionResponse } from "./types.js";

test("dispatches known actions with standardized success envelopes", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-"));
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("write_file", writeFile);

  await core.handleMessage(
    { id: "1", action: "write_file", payload: { path: "hello.txt", content: "hello" } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir } }
  );

  assert.deepEqual(responses[0], {
    id: "1",
    action: "write_file",
    success: true,
    payload: { result: "File written successfully" },
  });
  assert.equal(await fs.readFile(path.join(rootDir, "hello.txt"), "utf8"), "hello");
});

test("returns failure envelope for unknown actions", async () => {
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  await core.handleMessage(
    { id: "2", action: "missing", payload: {} },
    { sendResp: (resp) => responses.push(resp), env: { rootDir: process.cwd() } }
  );

  assert.equal(responses[0].success, false);
  assert.match(responses[0].error ?? "", /Unknown action: missing/);
});

test("lists registered actions in stable order", () => {
  const core = new ActionExecutorCore();
  core.registerAction("z_action", async () => {});
  core.registerAction("a_action", async () => {});

  assert.deepEqual(core.listActions(), ["a_action", "z_action"]);
});

test("registers action descriptors without changing action ordering", () => {
  const core = new ActionExecutorCore();
  core.registerAction("lights_turn_on", async () => {}, {
    capability: "lights",
    capabilityLabel: "Lights",
    label: "Turn on",
    kind: "actuator",
  });
  core.registerAction("sensor_read_temperature", async () => {}, {
    capability: "temperature",
    capabilityLabel: "Temperature",
    label: "Read temperature",
    kind: "sensor",
    parameters: [
      {
        name: "sensorId",
        label: "Sensor",
        type: "string",
        defaultValue: "ambient",
        advanced: true,
      },
    ],
  });

  assert.deepEqual(core.listActions(), ["lights_turn_on", "sensor_read_temperature"]);
  assert.deepEqual(core.listActionDescriptors(), [
    {
      action: "lights_turn_on",
      capability: "lights",
      capabilityLabel: "Lights",
      label: "Turn on",
      kind: "actuator",
    },
    {
      action: "sensor_read_temperature",
      capability: "temperature",
      capabilityLabel: "Temperature",
      label: "Read temperature",
      kind: "sensor",
      parameters: [
        {
          name: "sensorId",
          label: "Sensor",
          type: "string",
          defaultValue: "ambient",
          advanced: true,
        },
      ],
    },
  ]);
});

test("registers grouped capabilities as normal actions with descriptors", () => {
  const core = new ActionExecutorCore();
  core.registerCapability({
    capability: "lights",
    capabilityLabel: "Lights",
    actions: [
      { action: "lights_turn_off", label: "Turn off", kind: "actuator", handler: async () => {} },
      {
        action: "lights_turn_on",
        label: "Turn on",
        kind: "actuator",
        parameters: [
          {
            name: "zone",
            label: "Zone",
            type: "string",
            advanced: true,
          },
        ],
        handler: async () => {},
      },
    ],
  });

  assert.deepEqual(core.listActions(), ["lights_turn_off", "lights_turn_on"]);
  assert.deepEqual(core.listActionDescriptors(), [
    {
      action: "lights_turn_off",
      capability: "lights",
      capabilityLabel: "Lights",
      label: "Turn off",
      kind: "actuator",
    },
    {
      action: "lights_turn_on",
      capability: "lights",
      capabilityLabel: "Lights",
      label: "Turn on",
      kind: "actuator",
      parameters: [
        {
          name: "zone",
          label: "Zone",
          type: "string",
          advanced: true,
        },
      ],
    },
  ]);
});

test("rejects malformed action descriptor parameters", () => {
  const core = new ActionExecutorCore();

  assert.throws(() => {
    core.registerAction("servo_set_angle", async () => {}, {
      capability: "servo",
      capabilityLabel: "Servo",
      label: "Set angle",
      kind: "actuator",
      parameters: [
        {
          name: "bad-name",
          label: "Angle",
          type: "integer",
        },
      ],
    });
  }, /parameter name is invalid/);

  assert.throws(() => {
    core.registerAction("fan_set_mode", async () => {}, {
      capability: "fan",
      capabilityLabel: "Fan",
      label: "Set mode",
      kind: "actuator",
      parameters: [
        {
          name: "mode",
          label: "Mode",
          type: "enum",
        },
      ],
    });
  }, /Enum parameter requires options/);
});

test("filesystem actions cannot escape rootDir", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-"));
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("read_file", readFile);

  await core.handleMessage(
    { id: "3", action: "read_file", payload: { path: "../outside.txt" } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir } }
  );

  assert.equal(responses[0].success, false);
  assert.match(responses[0].error ?? "", /escapes allowed local agent roots/);
});

test("filesystem actions respect multiple allowed roots", async () => {
  const rootA = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-a-"));
  const rootB = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-b-"));
  await fs.writeFile(path.join(rootB, "shared.txt"), "from-b");
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("read_file", readFile);

  await core.handleMessage(
    { id: "multi-root", action: "read_file", payload: { path: path.join(rootB, "shared.txt") } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir: rootA, allowedRoots: [rootA, rootB], workingDirectory: rootA } }
  );

  assert.equal(responses[0].success, true);
  assert.equal((responses[0].payload as any).content, "from-b");
});

test("filesystem actions cannot escape allowed roots through a directory link", async (t) => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-root-"));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-outside-"));
  await fs.writeFile(path.join(outsideDir, "secret.txt"), "outside");
  const link = path.join(rootDir, "escape");
  t.after(async () => {
    await fs.rm(link, { force: true });
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });
  // Junctions also redirect directory access, without requiring elevation on Windows.
  await fs.symlink(outsideDir, link, process.platform === "win32" ? "junction" : "dir");
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("read_file", readFile);
  await core.handleMessage(
    { id: "symlink-escape", action: "read_file", payload: { path: "escape/secret.txt" } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir } }
  );

  assert.equal(responses[0].success, false);
  assert.match(responses[0].error ?? "", /escapes allowed local agent roots/);
});

test("filesystem paths remain inside a filesystem-volume root", async () => {
  const volumeRoot = path.parse(process.cwd()).root;
  const resolved = safeWorkspacePath(process.cwd(), {
    rootDir: volumeRoot,
    allowedRoots: [volumeRoot],
    workingDirectory: volumeRoot,
  });

  assert.equal(resolved, path.resolve(process.cwd()));
});

test("unrestricted allowed roots permits paths outside cwd root", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-root-"));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-outside-"));
  await fs.writeFile(path.join(outsideDir, "outside.txt"), "outside");
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("read_file", readFile);

  await core.handleMessage(
    { id: "unrestricted", action: "read_file", payload: { path: path.join(outsideDir, "outside.txt") } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir, allowedRoots: ["*"], workingDirectory: rootDir } }
  );

  assert.equal(responses[0].success, true);
  assert.equal((responses[0].payload as any).content, "outside");
});

test("shell action respects cwd under rootDir", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-"));
  await fs.mkdir(path.join(rootDir, "sub"));
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("exec", execCommand);

  await core.handleMessage(
    { id: "4", action: "exec", payload: { command: `${JSON.stringify(process.execPath)} -e \"console.log(process.cwd())\"`, cwd: "sub" } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir } }
  );

  assert.equal(responses[0].success, true);
  assert.equal((responses[0].payload as any).stdout.trim(), path.join(rootDir, "sub"));
});

test("shell action rejects cwd outside allowed roots", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-"));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-outside-"));
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("exec", execCommand);

  await core.handleMessage(
    { id: "shell-outside", action: "exec", payload: { command: "node -e \"console.log(process.cwd())\"", cwd: outsideDir } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir, allowedRoots: [rootDir], workingDirectory: rootDir } }
  );

  assert.equal(responses[0].success, false);
  assert.match(responses[0].error ?? "", /escapes allowed local agent roots/);
});

test("permission-denied actions fail clearly", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-action-core-"));
  const core = new ActionExecutorCore();
  const responses: ActionResponse[] = [];

  core.registerAction("exec", execCommand);

  await core.handleMessage(
    { id: "deny-shell", action: "exec", payload: { command: "node -e \"console.log('nope')\"" } },
    { sendResp: (resp) => responses.push(resp), env: { rootDir, permissions: { shell: false } } }
  );

  assert.equal(responses[0].success, false);
  assert.match(responses[0].error ?? "", /permission denied for shell actions/);
});
