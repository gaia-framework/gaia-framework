import { expect } from "chai";
import { createHash } from "node:crypto";
import {
  computeInstructionBundleHash,
  validateCodeReviewFileSummaries,
  validateCodeReviewWorkUnitSummary,
} from "./CodeReviewResult.js";

describe("CodeReviewResult", () => {
  it("requires exactly one summary for every work-unit file", () => {
    expect(validateCodeReviewFileSummaries([
      { path: "a.ts", summary: "Updates A." },
      { path: "b.ts", summary: "Updates B." },
    ], ["a.ts", "b.ts"])).to.have.length(2);
    expect(() => validateCodeReviewFileSummaries([
      { path: "a.ts", summary: "Updates A." },
    ], ["a.ts", "b.ts"])).to.throw("complete work unit");
  });

  it("rejects duplicate and unknown file summaries", () => {
    expect(() => validateCodeReviewFileSummaries([
      { path: "a.ts", summary: "First." },
      { path: "a.ts", summary: "Second." },
    ], ["a.ts", "b.ts"])).to.throw("unknown or duplicate");
  });

  it("rejects sparse file-summary and change arrays", () => {
    expect(() => validateCodeReviewFileSummaries(
      new Array<{ path: string; summary: string }>(1),
      ["a.ts"],
    )).to.throw("missing item");
    expect(() => validateCodeReviewWorkUnitSummary({
      overview: "Updates source handling.",
      changes: new Array<string>(1),
    })).to.throw("missing item");
  });

  it("preserves canonical Git paths without trimming or rewriting backslashes", () => {
    const path = " leading-space/src\\file.ts ";
    expect(validateCodeReviewFileSummaries([
      { path, summary: "Updates the unusual path." },
    ], [path])).to.deep.equal([
      { path, summary: "Updates the unusual path." },
    ]);
    expect(() => validateCodeReviewFileSummaries([
      { path: path.trim(), summary: "Changes the path identity." },
    ], [path])).to.throw("unknown or duplicate");
  });

  it("validates bounded work-unit reports and hashes ordered instruction provenance", () => {
    const summary = validateCodeReviewWorkUnitSummary({
      overview: "Updates source handling.",
      changes: ["Adds validation."],
    });
    expect(summary.overview).to.equal("Updates source handling.");
    const contentHash = createHash("sha256").update("Rules", "utf8").digest("hex");
    const hash = computeInstructionBundleHash([{
      path: "AGENTS.md",
      content: "Rules",
      contentHash,
    }]);
    expect(hash).to.match(/^[a-f0-9]{64}$/);
    expect(() => computeInstructionBundleHash([{
      path: "AGENTS.md",
      content: "Changed rules",
      contentHash,
    }])).to.throw("does not match");
  });
});
