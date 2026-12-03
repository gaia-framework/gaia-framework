import { expect } from "chai";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  loadCodeReviewPromptBundleFromPackageRoot,
} from "./CodeReviewPromptBundleLoader.js";

const RESOURCE_NAMES = [
  "code-review-agent.md",
  "code-review-verifier.md",
  "code-review-report.md",
] as const;

describe("CodeReviewPromptBundleLoader", () => {
  let packageRoot: string;

  beforeEach(() => {
    packageRoot = mkdtempSync(path.join(tmpdir(), "gaia-code-review-prompts-"));
    mkdirSync(path.join(packageRoot, "resources", "prompts"), { recursive: true });
    writeResources(packageRoot, "Prompt instructions");
  });

  afterEach(() => {
    rmSync(packageRoot, { recursive: true, force: true });
  });

  it("normalizes and freezes the complete prompt bundle", () => {
    writeResources(packageRoot, "\uFEFFPrompt\r\ninstructions\r\n");
    const bundle = loadCodeReviewPromptBundleFromPackageRoot(packageRoot);

    expect(bundle.reviewInstructions).to.equal("Prompt\ninstructions");
    expect(bundle.verificationInstructions).to.equal("Prompt\ninstructions");
    expect(bundle.reportInstructions).to.equal("Prompt\ninstructions");
    expect(bundle.contentHash).to.match(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(bundle)).to.equal(true);
  });

  it("changes the bundle hash when any prompt changes", () => {
    const original = loadCodeReviewPromptBundleFromPackageRoot(packageRoot);
    writeFileSync(resourcePath(packageRoot, "code-review-verifier.md"), "Changed verifier", "utf8");
    const changed = loadCodeReviewPromptBundleFromPackageRoot(packageRoot);

    expect(changed.contentHash).to.not.equal(original.contentHash);
  });

  for (const invalid of [
    { name: "blank", value: " \r\n ", message: "must not be empty" },
    { name: "NUL-containing", value: "review\0prompt", message: "contains a NUL" },
    { name: "oversized", value: "a".repeat((128 * 1024) + 1), message: "exceeds the 131072-byte limit" },
  ]) {
    it(`rejects a ${invalid.name} prompt resource`, () => {
      writeFileSync(resourcePath(packageRoot, "code-review-agent.md"), invalid.value, "utf8");
      expect(() => loadCodeReviewPromptBundleFromPackageRoot(packageRoot)).to.throw(invalid.message);
    });
  }

  it("reports a missing prompt resource without exposing unrelated data", () => {
    rmSync(resourcePath(packageRoot, "code-review-report.md"));
    expect(() => loadCodeReviewPromptBundleFromPackageRoot(packageRoot))
      .to.throw('Unable to load code-review prompt resource "code-review-report.md": ENOENT');
  });
});

function writeResources(packageRoot: string, content: string): void {
  for (const name of RESOURCE_NAMES) writeFileSync(resourcePath(packageRoot, name), content, "utf8");
}

function resourcePath(packageRoot: string, name: string): string {
  return path.join(packageRoot, "resources", "prompts", name);
}
