import { expect } from "chai";
import {
  boundCodeReviewEvidenceToUnitBudget,
  planCodeReviewWorkUnits,
} from "./CodeReviewWorkUnitPlanner.js";

describe("CodeReviewWorkUnitPlanner", () => {
  it("uses the complete agent estimate and file ceiling deterministically", () => {
    const files = ["a.ts", "b.ts", "c.ts"].map(path => ({
      path,
      status: "modified" as const,
      headContent: "x".repeat(10),
    }));
    const units = planCodeReviewWorkUnits({
      reviewId: "review",
      files,
      maximumTokens: 25,
      maximumFiles: 2,
      model: "openai/gpt-5.6-terra",
      pullRequestTitle: "Review",
      pullRequestBody: "",
      changedFilePaths: files.map(file => file.path),
      agent: { estimateReviewInputTokens: input => input.files.length * 10 },
    });
    expect(units.map(unit => unit.persisted.filePaths)).to.deep.equal([
      ["a.ts", "b.ts"],
      ["c.ts"],
    ]);
    expect(units[0]?.persisted.id).to.equal(planCodeReviewWorkUnits({
      reviewId: "review",
      files,
      maximumTokens: 25,
      maximumFiles: 2,
      model: "openai/gpt-5.6-terra",
      pullRequestTitle: "Review",
      pullRequestBody: "",
      changedFilePaths: files.map(file => file.path),
      agent: { estimateReviewInputTokens: input => input.files.length * 10 },
    })[0]?.persisted.id);
  });

  it("fails when one complete file request exceeds the evidence budget", () => {
    expect(() => planCodeReviewWorkUnits({
      reviewId: "review",
      files: [{ path: "large.ts", status: "modified", headContent: "large" }],
      maximumTokens: 9,
      maximumFiles: 20,
      model: "openai/gpt-5.6-terra",
      pullRequestTitle: "Review",
      pullRequestBody: "",
      changedFilePaths: ["large.ts"],
      agent: { estimateReviewInputTokens: () => 10 },
    })).to.throw("cannot fit in one bounded review unit");
  });

  it("rejects a non-positive work-unit file ceiling", () => {
    expect(() => planCodeReviewWorkUnits({
      reviewId: "review",
      files: [{ path: "a.ts", status: "modified", headContent: "source" }],
      maximumTokens: 100,
      maximumFiles: 0,
      model: "openai/gpt-5.6-terra",
      pullRequestTitle: "Review",
      pullRequestBody: "",
      changedFilePaths: ["a.ts"],
      agent: { estimateReviewInputTokens: () => 10 },
    })).to.throw("file limit must be a positive integer");
  });

  it("rejects non-finite and non-positive work-unit token ceilings", () => {
    for (const maximumTokens of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => planCodeReviewWorkUnits({
        reviewId: "review",
        files: [{ path: "a.ts", status: "modified", headContent: "source" }],
        maximumTokens,
        maximumFiles: 20,
        model: "openai/gpt-5.6-terra",
        pullRequestTitle: "Review",
        pullRequestBody: "",
        changedFilePaths: ["a.ts"],
        agent: { estimateReviewInputTokens: () => 10 },
      })).to.throw("token limit must be a positive integer");
    }
  });

  it("rejects malformed token estimates from an agent adapter", () => {
    for (const estimate of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
      expect(() => planCodeReviewWorkUnits({
        reviewId: "review",
        files: [{ path: "a.ts", status: "modified", headContent: "source" }],
        maximumTokens: 100,
        maximumFiles: 20,
        model: "openai/gpt-5.6-terra",
        pullRequestTitle: "Review",
        pullRequestBody: "",
        changedFilePaths: ["a.ts"],
        agent: { estimateReviewInputTokens: () => estimate },
      })).to.throw("token estimate must be a non-negative safe integer");
    }
  });

  it("uses a proven-complete patch for an oversized canonical file", () => {
    const bounded = boundCodeReviewEvidenceToUnitBudget({
      files: [{
        path: "large.ts",
        status: "modified",
        patch: "@@ -1 +1 @@\n-old\n+new",
        patchComplete: true,
        baseContent: "a".repeat(100),
        headContent: "b".repeat(100),
      }],
      maximumTokens: 50,
      model: "openai/gpt-5.6-terra",
      pullRequestTitle: "Review",
      pullRequestBody: "",
      changedFilePaths: ["large.ts"],
      agent: {
        estimateReviewInputTokens: input => input.files[0]?.reviewSourceMode === "patch-only" ? 20 : 200,
      },
    });
    expect(bounded[0]?.reviewSourceMode).to.equal("patch-only");
    expect(bounded[0]?.headContent).to.have.length(100);
  });

  it("does not reduce oversized evidence from an unproven patch", () => {
    const attemptedModes: Array<string | undefined> = [];
    expect(() => boundCodeReviewEvidenceToUnitBudget({
      files: [{
        path: "large.ts",
        status: "modified",
        patch: "@@ -1 +1 @@\n-old\n+new",
        patchComplete: false,
        headContent: "b".repeat(100),
      }],
      maximumTokens: 50,
      model: "openai/gpt-5.6-terra",
      pullRequestTitle: "Review",
      pullRequestBody: "",
      changedFilePaths: ["large.ts"],
      agent: {
        estimateReviewInputTokens: input => {
          attemptedModes.push(input.files[0]?.reviewSourceMode);
          return 200;
        },
      },
    })).to.throw("cannot fit in one bounded review unit");
    expect(attemptedModes).to.deep.equal(["full-source"]);
  });
});
