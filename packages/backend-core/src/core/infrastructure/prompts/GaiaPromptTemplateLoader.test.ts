import { expect } from "chai";
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  getBundledGaiaPromptTemplates,
  getBundledSubagentPromptTemplates,
  loadSubagentPromptTemplatesFromPackageRoot,
  loadGaiaPromptTemplatesFromPackageRoot,
  normalizeGaiaPromptTemplate,
  resolveBackendCorePackageRoot,
  resolveGaiaPromptTemplates,
} from "./GaiaPromptTemplateLoader.js";

describe("GaiaPromptTemplateLoader", () => {
  let packageRoot: string;

  beforeEach(async () => {
    packageRoot = await mkdtemp(path.join(tmpdir(), "gaia-prompt-loader-"));
    await writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "@gaia-framework/backend-core" }),
    );
    await mkdir(path.join(packageRoot, "resources", "prompts"), { recursive: true });
    await writeFile(
      path.join(packageRoot, "resources", "prompts", "default-system.md"),
      "\uFEFF  System\r\nprompt  \r\n",
    );
    await writeFile(
      path.join(packageRoot, "resources", "prompts", "memory-context.md"),
      "Memory prefix\n",
    );
    await writeFile(
      path.join(packageRoot, "resources", "prompts", "conversation-recap.md"),
      "Recap instructions\n",
    );
    await writeFile(path.join(packageRoot, 'resources', 'prompts', 'subagent-parent.md'), '\uFEFF Parent\r\nguidance \r\n');
    await writeFile(path.join(packageRoot, 'resources', 'prompts', 'subagent-child.md'), 'Child guidance\n');
  });

  afterEach(async () => {
    await rm(packageRoot, { recursive: true, force: true });
  });

  it("finds the package root from source and compiled module locations", () => {
    const sourceUrl = pathToFileURL(path.join(
      packageRoot,
      "src",
      "core",
      "infrastructure",
      "prompts",
      "loader.ts",
    )).href;
    const compiledUrl = pathToFileURL(path.join(
      packageRoot,
      "build",
      "src",
      "core",
      "infrastructure",
      "prompts",
      "loader.js",
    )).href;

    expect(resolveBackendCorePackageRoot(sourceUrl)).to.equal(packageRoot);
    expect(resolveBackendCorePackageRoot(compiledUrl)).to.equal(packageRoot);
  });

  it("resolves resources independently of the current working directory", async () => {
    const originalDirectory = process.cwd();
    const unrelatedDirectory = await mkdtemp(path.join(tmpdir(), "gaia-prompt-cwd-"));

    try {
      process.chdir(unrelatedDirectory);
      const moduleUrl = pathToFileURL(path.join(packageRoot, "build", "src", "loader.js")).href;

      expect(resolveBackendCorePackageRoot(moduleUrl)).to.equal(packageRoot);
      expect(loadGaiaPromptTemplatesFromPackageRoot(packageRoot).defaultSystemMessage)
        .to.equal("System\nprompt");
      expect(loadSubagentPromptTemplatesFromPackageRoot(packageRoot).parentCoordination)
        .to.equal('Parent\nguidance');
    } finally {
      process.chdir(originalDirectory);
      await rm(unrelatedDirectory, { recursive: true, force: true });
    }
  });

  it('normalizes and freezes both subagent resources and caches the bundled pair', () => {
    const templates = loadSubagentPromptTemplatesFromPackageRoot(packageRoot);

    expect(templates).to.deep.equal({ parentCoordination: 'Parent\nguidance', childCoordination: 'Child guidance' });
    expect(Object.isFrozen(templates)).to.equal(true);
    const firstLoad = getBundledSubagentPromptTemplates();
    const secondLoad = getBundledSubagentPromptTemplates();

    expect(secondLoad).to.equal(firstLoad);
    expect(firstLoad.childCoordination).to.include('preserve other workers');
  });

  for (const name of ['subagent-parent.md', 'subagent-child.md']) {
    it(`rejects missing, blank, NUL-containing and oversized ${name}`, async () => {
      const resource = path.join(packageRoot, 'resources', 'prompts', name);

      await rm(resource);
      expect(() => loadSubagentPromptTemplatesFromPackageRoot(packageRoot)).to.throw(name);

      for (const invalid of ['  \r\n', 'bad\0text', 'x'.repeat(128 * 1024 + 1)]) {
        await writeFile(resource, invalid);
        expect(() => loadSubagentPromptTemplatesFromPackageRoot(packageRoot)).to.throw(name);
      }
    });
  }

  it("normalizes and freezes bundled prompt templates", () => {
    const templates = loadGaiaPromptTemplatesFromPackageRoot(packageRoot);

    expect(templates).to.deep.equal({
      defaultSystemMessage: "System\nprompt",
      memoryMessagePrefix: "Memory prefix",
      conversationRecapInstructions: "Recap instructions",
    });
    expect(Object.isFrozen(templates)).to.equal(true);
  });

  it("rejects missing, unreadable, blank, NUL-containing, and oversized resources", async () => {
    const promptPath = path.join(
      packageRoot,
      "resources",
      "prompts",
      "default-system.md",
    );

    await rm(promptPath);
    expect(() => loadGaiaPromptTemplatesFromPackageRoot(packageRoot)).to.throw(
      /default-system\.md/,
    );

    await mkdir(promptPath);
    expect(() => loadGaiaPromptTemplatesFromPackageRoot(packageRoot)).to.throw(
      /Unable to load GAIA prompt resource "default-system\.md"/,
    );
    await rm(promptPath, { recursive: true });

    await writeFile(promptPath, "   \n");
    expect(() => loadGaiaPromptTemplatesFromPackageRoot(packageRoot)).to.throw(
      /must not be empty/,
    );

    await writeFile(promptPath, "bad\0prompt");
    expect(() => loadGaiaPromptTemplatesFromPackageRoot(packageRoot)).to.throw(
      /NUL character/,
    );

    await writeFile(promptPath, "x".repeat((128 * 1024) + 1));
    expect(() => loadGaiaPromptTemplatesFromPackageRoot(packageRoot)).to.throw(
      /exceeds the 131072-byte limit/,
    );
  });

  it("applies partial overrides without replacing the other bundled prompt", () => {
    const defaults = getBundledGaiaPromptTemplates();
    const templates = resolveGaiaPromptTemplates({
      defaultSystemMessage: "Custom system prompt",
    });

    expect(templates.defaultSystemMessage).to.equal("Custom system prompt");
    expect(templates.memoryMessagePrefix).to.equal(defaults.memoryMessagePrefix);
    expect(templates.conversationRecapInstructions).to.equal(defaults.conversationRecapInstructions);
    expect(Object.isFrozen(templates)).to.equal(true);
  });

  it("rejects invalid override values", () => {
    expect(() => resolveGaiaPromptTemplates({ defaultSystemMessage: "  " })).to.throw(
      /must not be empty/,
    );
    expect(() => normalizeGaiaPromptTemplate(null, "override")).to.throw(
      /must be a string/,
    );
    expect(() => normalizeGaiaPromptTemplate("bad\0prompt", "override")).to.throw(
      /NUL character/,
    );
  });

  it("caches bundled templates for the lifetime of the process", () => {
    const firstLoad = getBundledGaiaPromptTemplates();
    const secondLoad = getBundledGaiaPromptTemplates();

    expect(secondLoad).to.equal(firstLoad);
  });

  it("bundles the complete memory lifecycle and safety policy", () => {
    const prompt = getBundledGaiaPromptTemplates().defaultSystemMessage;

    expect(prompt).to.include("`create_memory`");
    expect(prompt).to.include("`search_memories`");
    expect(prompt).to.include("`update_memory`");
    expect(prompt).to.include("`delete_memory`");
    expect(prompt).to.include("directly stated or confirmed by the user");
    expect(prompt).to.include("Never store passwords, API keys");
    expect(prompt).to.include("until the corresponding tool succeeds");
  });

  it("bundles honest recap guidance for selections larger than the tool limit", () => {
    const prompt = getBundledGaiaPromptTemplates().defaultSystemMessage;

    expect(prompt).to.include("One recap accepts at most 10 conversations");
    expect(prompt).to.include("do not pass more than 10 IDs");
    expect(prompt).to.include("combine multiple bounded recap calls and claim comprehensive coverage");
    expect(prompt).to.include("clearly disclose that the recap is not exhaustive");
    expect(prompt).to.include("pass the same timezone-aware `dateFrom` and `dateTo` values");
    expect(prompt).to.include("selection returns `nextCursor`");
  });
});
