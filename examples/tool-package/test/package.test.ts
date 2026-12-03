import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const root = path.resolve(packageRoot, "../..");
// Cold public-entrypoint imports traverse the framework's provider graph and can
// exceed a minute on Windows. This only changes the disposable test's deadline.
const consumerTimeoutMs = process.platform === "win32" ? 180_000 : 60_000;
const testTimeoutMs = process.platform === "win32" ? 240_000 : 120_000;

test("packed public entrypoint works in a separate typed consumer", { timeout: testTimeoutMs }, async () => {
  const tempRoot = await realpath(tmpdir());
  const consumer = await mkdtemp(path.join(tempRoot, "gaia-tool-package-"));

  try {
    const archive = path.join(consumer, "example-tools.tgz");
    const scope = path.join(consumer, "node_modules/@gaia-framework");
    const installed = path.join(scope, "example-tools");

    await mkdir(installed, { recursive: true });

    await run(process.execPath, [
      path.join(root, ".yarn/releases/yarn-4.12.0.cjs"),
      "workspace", "@gaia-framework/example-tools", "pack", "--out", archive,
    ], { cwd: root });
    await run("tar", ["-xf", archive, "-C", installed, "--strip-components=1"]);

    assert.deepEqual((await readdir(installed)).sort(), ["README.md", "dist", "package.json"]);

    const manifest = JSON.parse(await readFile(path.join(installed, "package.json"), "utf8"));

    assert.equal(manifest.exports["."].import, "./dist/index.js");
    assert.equal(manifest.exports["."].types, "./dist/index.d.ts");

    // The tool package is extracted from its tarball. The compiled framework peer
    // shares this checkout's dependency installation; this is not a registry install.
    await symlink(
      path.join(root, "packages/backend-core"),
      path.join(scope, "backend-core"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await writeFile(path.join(consumer, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(path.join(consumer, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        types: ["node"],
        typeRoots: [path.join(root, "node_modules/@types")],
      },
      include: ["consumer.ts"],
    }));
    await copyFile(path.join(packageRoot, "test/fixtures/consumer.ts"), path.join(consumer, "consumer.ts"));

    await run(process.execPath, [
      path.join(root, "node_modules/typescript/bin/tsc"),
      "-p", path.join(consumer, "tsconfig.json"),
    ], { cwd: consumer });
    await run(process.execPath, [path.join(consumer, "consumer.ts")], { cwd: consumer, timeout: consumerTimeoutMs });
  } finally {
    const relative = path.relative(tempRoot, consumer);

    assert.equal(path.dirname(consumer), tempRoot);
    assert.ok(relative.startsWith("gaia-tool-package-") && !relative.includes(path.sep));

    await rm(consumer, { recursive: true, force: true });
  }
});
