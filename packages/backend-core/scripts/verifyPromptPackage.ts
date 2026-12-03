import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

type PromptLoader = Pick<typeof import('../src/core/infrastructure/prompts/GaiaPromptTemplateLoader.js'), 'loadGaiaPromptTemplatesFromPackageRoot' | 'loadSubagentPromptTemplatesFromPackageRoot'>;

type CodeReviewLoader = Pick<typeof import('../src/modules/code-review/infrastructure/ai/CodeReviewPromptBundleLoader.js'), 'loadCodeReviewPromptBundleFromPackageRoot'>;

function assertPromptLoader(value: unknown): asserts value is PromptLoader {
    if (typeof value !== 'object' || value === null || !('loadGaiaPromptTemplatesFromPackageRoot' in value)
        || typeof value.loadGaiaPromptTemplatesFromPackageRoot !== 'function'
        || !('loadSubagentPromptTemplatesFromPackageRoot' in value)
        || typeof value.loadSubagentPromptTemplatesFromPackageRoot !== 'function')
        throw new Error('Packed GAIA prompt loader export is missing');
}

function assertCodeReviewLoader(value: unknown): asserts value is CodeReviewLoader {
    if (typeof value !== 'object' || value === null || !('loadCodeReviewPromptBundleFromPackageRoot' in value)
        || typeof value.loadCodeReviewPromptBundleFromPackageRoot !== 'function')
        throw new Error('Packed code-review prompt loader export is missing');
}

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "gaia-backend-core-pack-"));
const archivePath = path.join(temporaryDirectory, "backend-core.tgz");

async function resolveYarnEntrypoint(startDirectory: string): Promise<string> {
    let currentDirectory = startDirectory;
    while (true) {
        const yarnConfigPath = path.join(currentDirectory, ".yarnrc.yml");
        if (existsSync(yarnConfigPath)) {
            const yarnConfig = await readFile(yarnConfigPath, "utf8");
            const yarnPath = /^yarnPath:\s*["']?([^\r\n"']+)/m.exec(yarnConfig)?.[1]?.trim();
            if (!yarnPath) {
                throw new Error(`Unable to resolve yarnPath from ${yarnConfigPath}.`);
            }
            return path.resolve(currentDirectory, yarnPath);
        }
        const parentDirectory = path.dirname(currentDirectory);
        if (parentDirectory === currentDirectory) {
            throw new Error("Unable to locate the repository Yarn entrypoint.");
        }
        currentDirectory = parentDirectory;
    }
}

function run(command: string, args: readonly string[], cwd: string): void {
    const result = spawnSync(command, args, {
        cwd,
        encoding: "utf8",
        stdio: "pipe",
        windowsHide: true,
        timeout: 120000,
    });
    if (result.status !== 0) {
        throw new Error(`${command} ${args.join(" ")} failed: ${result.error?.message || result.stderr || result.stdout || "unknown error"}`);
    }
}

try {
    const yarnEntrypoint = await resolveYarnEntrypoint(packageRoot);
    run(process.execPath, [yarnEntrypoint, "pack", "--out", archivePath], packageRoot);
    run("tar", ["-xf", archivePath, "-C", temporaryDirectory], packageRoot);
    const extractedRoot = path.join(temporaryDirectory, "package");
    const expectedResources = [
        path.join(extractedRoot, "resources", "prompts", "default-system.md"),
        path.join(extractedRoot, "resources", "prompts", "memory-context.md"),
        path.join(extractedRoot, "resources", "prompts", "conversation-recap.md"),
        path.join(extractedRoot, "resources", "prompts", "subagent-parent.md"),
        path.join(extractedRoot, "resources", "prompts", "subagent-child.md"),
        path.join(extractedRoot, "resources", "prompts", "code-review-agent.md"),
        path.join(extractedRoot, "resources", "prompts", "code-review-verifier.md"),
        path.join(extractedRoot, "resources", "prompts", "code-review-report.md"),
    ];
    for (const resourcePath of expectedResources) {
        if (!existsSync(resourcePath) || !(await readFile(resourcePath, "utf8")).trim()) {
            throw new Error(`Packed backend-core prompt resource is missing or empty: ${resourcePath}`);
        }
    }
    const loaderUrl = pathToFileURL(path.join(extractedRoot, "build", "src", "core", "infrastructure", "prompts", "GaiaPromptTemplateLoader.js")).href;
    const promptModule: unknown = await import(loaderUrl);
    assertPromptLoader(promptModule);
    const { loadGaiaPromptTemplatesFromPackageRoot } = promptModule;
    const templates = loadGaiaPromptTemplatesFromPackageRoot(extractedRoot);
    const subagentTemplates = promptModule.loadSubagentPromptTemplatesFromPackageRoot(extractedRoot);
    if (!subagentTemplates.parentCoordination || !subagentTemplates.childCoordination) {
        throw new Error('Packed backend-core subagent prompts did not load successfully.');
    }
    if (!templates.defaultSystemMessage || !templates.memoryMessagePrefix || !templates.conversationRecapInstructions) {
        throw new Error("Packed backend-core prompt templates did not load successfully.");
    }
    const codeReviewLoaderUrl = pathToFileURL(path.join(extractedRoot, "build", "src", "modules", "code-review", "infrastructure", "ai", "CodeReviewPromptBundleLoader.js")).href;
    const codeReviewModule: unknown = await import(codeReviewLoaderUrl);
    assertCodeReviewLoader(codeReviewModule);
    const { loadCodeReviewPromptBundleFromPackageRoot } = codeReviewModule;
    const codeReviewPrompts = loadCodeReviewPromptBundleFromPackageRoot(extractedRoot);
    if (!codeReviewPrompts.reviewInstructions
        || !codeReviewPrompts.verificationInstructions
        || !codeReviewPrompts.reportInstructions
        || !/^[a-f0-9]{64}$/.test(codeReviewPrompts.contentHash)) {
        throw new Error("Packed backend-core code-review prompts did not load successfully.");
    }
    console.log("Verified bundled GAIA and code-review prompts in the packed backend-core artifact.");
}
finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
}
