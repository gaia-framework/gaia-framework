import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

async function command(args: string[]) {
  const { stdout } = await run(process.execPath, [entry, ...args], { windowsHide: true, timeout: 30000 });
  return JSON.parse(stdout);
}

test("the compiled CLI previews, applies and revokes a folder without connecting to GAIA", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gaia-cli-folder-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const path = join(root, "agent.json");
  const folder = join(root, "Trusted sources");
  const project = join(folder, "Calendar");
  const worktrees = join(root, "Worktrees");
  await mkdir(project, { recursive: true });
  await mkdir(worktrees);
  const git = (args: string[]) => run("git", args, {
    cwd: project,
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    },
  });
  await git(["init", "--template=", "-q", "-b", "develop"]);
  await git(["-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "--allow-empty", "-qm", "start"]);

  const common = ["--code-config", path, "--code-folder", folder];
  const args = [...common, "--worktrees", worktrees];
  const preview = await command(args);
  assert.equal(preview.version, 1);
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.repositories.map((row: { branch: string }) => row.branch), ["develop"]);
  for (const invalid of [
    ["--code-grant", "another"],
    ["--github-repository", "owner/project"],
    ["--allow-debug"],
    ["--code-folder", folder],
    ["--apply", "--expected-preview", "different"],
  ]) {
    await assert.rejects(command([...args, ...invalid]));
  }
  await assert.rejects(readFile(path), { code: "ENOENT" });
  const result = await command([...args, "--apply", "--expected-preview", preview.previewHash]);
  const [row] = result.repositories;
  assert.equal(row.handle, preview.repositories[0].handle);
  assert.equal(row.status, "granted");
  assert.equal(row.owned, true);
  assert.equal(row.repository, project);
  assert.ok(!("keyFile" in row));
  const revoke = await command([...common, "--revoke"]);
  const removed = await command([...common, "--revoke", "--apply", "--expected-preview", revoke.previewHash]);
  assert.equal(removed.repositories[0].status, "revoked");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { grants: {} });
});
