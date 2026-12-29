import { build } from "esbuild";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(appRoot, "..", "..");
const { values } = parseArgs({ options: { "output-dir": { type: "string" } } });
const customPath = values["output-dir"];
const defaultDir = path.join(appRoot, "dist", "sea");
const outDir = customPath === undefined ? await defaultOutput() : await newOutput(customPath);
const staging = await fs.mkdtemp(path.join(tmpdir(), "gaia-agent-sea-"));
const executableName = process.platform === "win32" ? "gaia-local-agent.exe" : "gaia-local-agent";
const bundleName = "local-agent.bundle.cjs";
const configName = "sea-config.json";
const blobName = "gaia-local-agent.blob";
const executablePath = path.join(staging, executableName);
const sentinelFuse = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

// All subprocesses and postject operate in a fresh, private directory. In
// particular, the output argument never becomes a Node or signing-tool argument.
try {
    console.log("Bundling local agent for Node SEA...");
    await bundle();
    const direct = supportsBuildSea();
    if (direct) {
        await writeSeaConfig(executableName);
        runNode(["--build-sea", configName], "create SEA executable");
    } else {
        await buildWithLegacyPostject();
    }
    await publish(direct);
} finally {
    await fs.rm(staging, { recursive: true, force: true });
}

const builtPath = path.join(outDir, executableName);
console.log(`Local agent executable written to ${path.relative(repoRoot, builtPath)}`);
console.log("Sign this executable in release CI before bundling it with desktop installers.");

async function defaultOutput() {
    for (const directory of [path.dirname(defaultDir), defaultDir]) {
        await fs.mkdir(directory, { recursive: true });
        if (!(await fs.lstat(directory)).isDirectory()) {
            throw new Error("The default SEA output must not be a link.");
        }
    }
    return defaultDir;
}

async function newOutput(requested: string) {
    // Canonicalize the existing parent (including macOS /tmp) only after
    // rejecting traversal, special devices, streams and UNC paths.
    const name = path.basename(requested);
    const parts = new Set(requested.split(process.platform === "win32" ? /[\\/]/ : "/"));
    const traversal = parts.has(".") || parts.has("..");
    const invalid = Array.from(requested).some(character => character.codePointAt(0)! < 32);
    if (!path.isAbsolute(requested) || !name || traversal || invalid || !isLocalPath(requested)) {
        throw new Error("--output-dir must name a fresh, absolute local directory without traversal.");
    }

    const parent = await fs.realpath(path.dirname(requested));
    const roots = await stagingRoots();
    const root = roots.find(dir => parent === dir || parent.startsWith(dir + path.sep));
    if (!root) {
        throw new Error("Use a SEA staging directory or authorize its parent with GAIA_SEA_OUTPUT_ROOT.");
    }

    const output = path.resolve(root, path.relative(root, parent), name);
    if (!output.startsWith(root + path.sep) || path.dirname(output) !== parent) {
        throw new Error("SEA output must stay within the approved staging directory.");
    }

    // Exclusive creation protects previously signed side-by-side releases.
    await fs.mkdir(output);
    return output;
}

async function stagingRoots() {
    // Compare physical parents to fixed project paths. A symlink inside the
    // checkout must not authorize its target. Resolve OS temp aliases separately.
    const roots = [
        path.dirname(defaultDir),
        path.join(repoRoot, "artifacts"),
        await fs.realpath(tmpdir()),
    ];
    if (process.platform === "darwin") roots.push(await fs.realpath("/tmp"));

    // External release staging is a build-environment decision, not a CLI option.
    const configured = process.env.GAIA_SEA_OUTPUT_ROOT;
    if (configured) {
        if (!path.isAbsolute(configured) || !isLocalPath(configured)) {
            throw new Error("GAIA_SEA_OUTPUT_ROOT must be an absolute local directory.");
        }
        roots.push(await fs.realpath(configured));
    }
    return roots.filter(root => root !== path.parse(root).root);
}

function isLocalPath(requested: string) {
    if (process.platform !== "win32") return true;
    const root = path.parse(requested).root;
    const subpath = requested.slice(root.length);
    return /^[a-z]:[\\/]$/i.test(root) && !/[:*?"<>|]/.test(subpath) &&
        subpath.split(/[\\/]/).every(part =>
            !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)
        );
}

async function publish(direct: boolean) {
    const outputs = [bundleName, configName, ...(direct ? [] : [blobName]), executableName];
    if (customPath === undefined) {
        // Refresh generated files only. Never recursively delete an output directory.
        for (const name of [bundleName, configName, blobName, executableName]) {
            await fs.rm(path.join(defaultDir, name), { force: true });
        }
    }
    for (const name of outputs) {
        await fs.copyFile(path.join(staging, name), path.join(outDir, name), fs.constants.COPYFILE_EXCL);
    }
}

async function bundle() {
    await build({
        // Our node-modules workspace can sit below an unrelated Yarn PnP project.
        // Start manifest discovery at the volume root and resolve from absolute entry paths.
        absWorkingDir: path.parse(appRoot).root,
        entryPoints: [path.join(appRoot, "src", "index.ts")],
        outfile: path.join(staging, bundleName),
        bundle: true,
        platform: "node",
        target: "node24",
        format: "cjs",
        packages: "bundle",
        sourcemap: false,
        logLevel: "info",
        banner: {
            js: "/* GAIA local-agent SEA bundle. Generated by apps/local-agent/scripts/build-sea.ts. */",
        },
    });
}

async function buildWithLegacyPostject() {
    await writeSeaConfig(blobName);
    runNode(["--experimental-sea-config", configName], "create SEA preparation blob");
    await fs.copyFile(process.execPath, executablePath);
    await removeCopiedBinarySignatureIfPossible();
    const postjectModule = await import("postject");
    const inject = postjectModule.inject ?? postjectModule.default?.inject;
    if (typeof inject !== "function") {
        throw new Error("postject did not expose an inject() function");
    }
    const blob = await fs.readFile(path.join(staging, blobName));
    await inject(executablePath, "NODE_SEA_BLOB", blob, {
        sentinelFuse,
        machoSegmentName: "NODE_SEA",
    });
}

async function writeSeaConfig(output: string) {
    const config = {
        main: bundleName,
        mainFormat: "commonjs",
        output,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
        execArgv: ["--no-warnings"],
        execArgvExtension: "env",
    };
    await fs.writeFile(path.join(staging, configName), `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function supportsBuildSea() {
    const result = spawnSync(process.execPath, ["--help"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    });
    return `${result.stdout}\n${result.stderr}`.includes("--build-sea");
}

function runNode(args: string[], description: string) {
    const result = spawnSync(process.execPath, args, {
        cwd: staging,
        stdio: "inherit",
    });
    if (result.status !== 0) {
        throw new Error(`Failed to ${description}`);
    }
}

async function removeCopiedBinarySignatureIfPossible() {
    if (process.platform === "win32") {
        // Use the newest installed Windows SDK, without a PATH lookup.
        const programFiles = process.env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)";
        const kits = path.join(programFiles, "Windows Kits", "10", "bin");
        const arch = process.arch === "ia32" ? "x86" : process.arch;
        const versions = existsSync(kits) ? await fs.readdir(kits) : [];
        const tool = versions
            .filter(version => /^\d+\.\d+\.\d+\.\d+$/.test(version))
            .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
            .map(version => path.join(kits, version, arch, "signtool.exe"))
            .find(existsSync);
        if (tool) {
            runOptionalSignatureTool(tool, ["remove", "/s", executableName]);
        } else {
            console.warn("Windows SDK signtool was not found. Keeping the copied Node signature.");
        }
        return;
    }
    if (process.platform === "darwin") {
        runOptionalSignatureTool("/usr/bin/codesign", ["--remove-signature", executableName]);
    }
}

function runOptionalSignatureTool(command: string, args: string[]) {
    const result = spawnSync(command, args, {
        cwd: staging,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error && "code" in result.error && result.error.code === "ENOENT") {
        console.warn(`${command} was not found; continuing without removing the copied Node signature.`);
        return;
    }
    if (result.status !== 0) {
        const details = result.stderr?.trim() || result.stdout?.trim() || `exit code ${result.status}`;
        console.warn(`${command} could not remove the copied Node signature (${details}); continuing.`);
    }
}
