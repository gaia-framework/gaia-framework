import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSanitizedShellEnvironment,
  executeBoundedShellCommand,
  resolveShellExecutionPolicy,
} from "./shell.js";

function nodeCommand(source: string): string {
  return `${JSON.stringify(process.execPath)} -e "${source.replaceAll('"', '\\"')}"`;
}

test("executes a bounded shell command", async () => {
  const result = await executeBoundedShellCommand(nodeCommand("process.stdout.write('hello')"), process.cwd(), {
    rootDir: process.cwd(),
  });

  assert.equal(result.stdout, "hello");
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.cancelled, false);
});

test("keeps complete UTF-8 characters on each side of the output limit", async () => {
  const result = await executeBoundedShellCommand(
    nodeCommand("const apple=String.fromCodePoint(0x1f34e);process.stdout.write('a'+apple+'b');process.stderr.write(apple)"),
    process.cwd(),
    { rootDir: process.cwd(), shell: { maximumOutputBytes: 4 } },
  );

  assert.equal(result.stdout, "a");
  assert.equal(result.stdoutTruncated, true);
  assert.equal(result.stderr, "🍎");
  assert.equal(result.stderrTruncated, false);
});

test("keeps malformed UTF-8 output within the encoded byte budget", async () => {
  const result = await executeBoundedShellCommand(
    nodeCommand("process.stdout.write(Buffer.from([255,255]));process.stderr.write(Buffer.from([97,240]))"),
    process.cwd(),
    { rootDir: process.cwd(), shell: { maximumOutputBytes: 4 } },
  );

  assert.equal(result.stdout, "�");
  assert.equal(result.stdoutTruncated, true);
  assert.equal(result.stderr, "a�");
  assert.equal(result.stderrTruncated, false);
});

test("truncates stdout and stderr independently", async () => {
  const result = await executeBoundedShellCommand(
    nodeCommand("process.stdout.write('123456789');process.stderr.write('abcdefghi')"),
    process.cwd(),
    { rootDir: process.cwd(), shell: { maximumOutputBytes: 4 } },
  );

  assert.equal(result.stdout, "1234");
  assert.equal(result.stderr, "abcd");
  assert.equal(result.stdoutTruncated, true);
  assert.equal(result.stderrTruncated, true);
});

test("times out and terminates a long-running process group", async () => {
  const result = await executeBoundedShellCommand(nodeCommand("setTimeout(()=>{},30000)"), process.cwd(), {
    rootDir: process.cwd(),
    shell: { timeoutMs: 25 },
  });

  assert.equal(result.timedOut, true);
  assert.notEqual(result.exitCode, 0);
});

test("cancels a running process", async () => {
  const controller = new AbortController();
  const pending = executeBoundedShellCommand(nodeCommand("setTimeout(()=>{},30000)"), process.cwd(), {
    rootDir: process.cwd(),
    abortSignal: controller.signal,
  });
  setTimeout(() => controller.abort(), 25);

  const result = await pending;
  assert.equal(result.cancelled, true);
});

test("explicitly unbounded durable commands still respond to cancellation", async () => {
  const controller = new AbortController();
  const pending = executeBoundedShellCommand(nodeCommand("setTimeout(()=>{},30000)"), process.cwd(), {
    rootDir: process.cwd(),
    shell: { timeoutMs: null },
    abortSignal: controller.signal,
  });
  setTimeout(() => controller.abort(), 25);

  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(result.timedOut, false);
});

test("filters secrets and accepts only safe explicitly named environment variables", () => {
  const result = buildSanitizedShellEnvironment({
    PATH: "/attacker-controlled/bin",
    DISPLAY: ":0",
    CUSTOM_REGION: "lab",
    GAIA_DEVICE_KEY: "secret",
    API_TOKEN: "secret",
  }, ["CUSTOM_REGION"]);

  assert.equal(result.DISPLAY, ":0");
  assert.equal(result.CUSTOM_REGION, "lab");
  assert.notEqual(result.PATH, "/attacker-controlled/bin");
  assert.equal(result.GAIA_DEVICE_KEY, undefined);
  assert.equal(result.API_TOKEN, undefined);
  assert.throws(
    () => resolveShellExecutionPolicy({ environmentAllowlist: ["API_TOKEN"] }),
    /not permitted/,
  );
});

test("rejects commands and limits outside their bounds", async () => {
  await assert.rejects(
    executeBoundedShellCommand("12345", process.cwd(), {
      rootDir: process.cwd(),
      shell: { maximumCommandLength: 4 },
    }),
    /exceeds the 4-character limit/,
  );
  assert.throws(
    () => resolveShellExecutionPolicy({ timeoutMs: 30 * 60_000 + 1 }),
    /between 1 and 1800000/,
  );
});
