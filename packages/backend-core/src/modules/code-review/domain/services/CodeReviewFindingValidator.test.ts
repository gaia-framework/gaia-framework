import { expect } from "chai";
import {
  computeCanonicalSourceHash,
  parseIntroducedLines,
  validateCodeReviewFindings,
} from "./CodeReviewFindingValidator.js";
import {
  CodeReviewSemanticValidationError,
} from "../errors/CodeReviewSemanticValidationError.js";
import { computeCodeReviewFindingFingerprint } from "../models/CodeReviewFinding.js";

describe("CodeReviewFindingValidator", () => {
  const patch = [
    "@@ -8,3 +8,4 @@",
    " unchanged",
    "-old value",
    "+new value",
    "+another value",
    " tail",
  ].join("\n");
  const headContent = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
  const files = [{
    path: "src/example.ts",
    status: "modified",
    patch,
    headContent,
    headContentHash: computeCanonicalSourceHash(headContent),
  }] as const;

  it("maps only introduced right-side diff lines", () => {
    expect([...parseIntroducedLines(patch)]).to.deep.equal([9, 10]);
  });

  it("maps introduced source lines whose content starts with plus characters", () => {
    expect([...parseIntroducedLines("@@ -1 +1 @@\n-old\n+++index;")]).to.deep.equal([1]);
  });

  it("does not create a phantom evidence line after a trailing newline", () => {
    const content = "const value = 1;\n";
    expect(() => validateCodeReviewFindings([{
      severity: "low",
      origin: "review",
      title: "Phantom line",
      explanation: "This cites a line beyond canonical source.",
      confidence: 0.8,
      location: { kind: "file", path: "src/trailing.ts" },
      evidence: [{
        path: "src/trailing.ts",
        revision: "head",
        startLine: 2,
        endLine: 2,
        contentHash: computeCanonicalSourceHash(content),
      }],
    }], [{
      path: "src/trailing.ts",
      status: "modified",
      headContent: content,
      headContentHash: computeCanonicalSourceHash(content),
    }], 10)).to.throw("evidence range is invalid");
  });

  it("accepts canonical evidence on an introduced line", () => {
    const findings = validateCodeReviewFindings([{
      severity: "high",
      origin: "review",
      title: "Incorrect retry condition",
      explanation: "The new branch skips the final retry.",
      confidence: 0.95,
      location: { kind: "inline", path: "src/example.ts", side: "RIGHT", line: 9 },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 8,
        endLine: 10,
        contentHash: files[0].headContentHash,
      }],
    }], files, 10);
    expect(findings).to.have.length(1);
    expect(Object.isFrozen(findings)).to.equal(true);
  });

  it("downgrades a grounded unchanged-line location to file level", () => {
    const [finding] = validateCodeReviewFindings([{
      severity: "medium",
      origin: "review",
      title: "Unsupported location",
      explanation: "This points at unchanged code.",
      confidence: 0.8,
      location: { kind: "inline", path: "src/example.ts", side: "RIGHT", line: 11 },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 11,
        endLine: 11,
        contentHash: files[0].headContentHash,
      }],
      suggestion: { replacement: "corrected value" },
    }], files, 10);
    expect(finding?.location).to.deep.equal({ kind: "file", path: "src/example.ts" });
    expect(finding).to.not.have.property("suggestion");
    expect(computeCodeReviewFindingFingerprint("review-1", finding!)).to.equal(
      computeCodeReviewFindingFingerprint("review-1", {
        ...finding!,
        location: { kind: "file", path: "src/example.ts" },
      }),
    );
  });

  it("downgrades a canonically valid left-side location to file level", () => {
    const baseContent = Array.from({ length: 20 }, (_, index) => `base ${index + 1}`).join("\n");
    const [finding] = validateCodeReviewFindings([{
      severity: "medium",
      origin: "review",
      title: "Deleted guard",
      explanation: "The change removes a required guard.",
      confidence: 0.9,
      location: { kind: "inline", path: "src/example.ts", side: "LEFT", line: 9 },
      evidence: [{
        path: "src/example.ts",
        revision: "base",
        startLine: 9,
        endLine: 9,
        contentHash: computeCanonicalSourceHash(baseContent),
      }],
    }], [{
      ...files[0],
      baseContent,
      baseContentHash: computeCanonicalSourceHash(baseContent),
    }], 10);
    expect(finding?.location).to.deep.equal({ kind: "file", path: "src/example.ts" });
  });

  it("rejects an inline location with no diff side", () => {
    expect(() => validateCodeReviewFindings([{
        severity: "medium",
        origin: "review",
        title: "Wrong diff side",
        explanation: "This location does not identify head-side changed source.",
        confidence: 0.9,
        location: { kind: "inline", path: "src/example.ts", line: 9 },
        evidence: [{
          path: "src/example.ts",
          revision: "head",
          startLine: 9,
          endLine: 9,
          contentHash: files[0].headContentHash,
        }],
      }], files, 10)).to.throw("Inline finding location is invalid");
  });

  it("rejects an inline location beyond the canonical source", () => {
    expect(() => validateCodeReviewFindings([{
      severity: "medium",
      origin: "review",
      title: "Fabricated range",
      explanation: "This location does not exist in canonical source.",
      confidence: 0.9,
      location: { kind: "inline", path: "src/example.ts", side: "RIGHT", line: 21 },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 20,
        endLine: 20,
        contentHash: files[0].headContentHash,
      }],
    }], files, 10)).to.throw("exceeds canonical source");
  });

  it("rejects an inline location for an unknown changed file", () => {
    expect(() => validateCodeReviewFindings([{
      severity: "medium",
      origin: "review",
      title: "Unknown file",
      explanation: "This file is outside the assigned evidence.",
      confidence: 0.9,
      location: { kind: "inline", path: "src/unknown.ts", side: "RIGHT", line: 1 },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 1,
        endLine: 1,
        contentHash: files[0].headContentHash,
      }],
    }], files, 10)).to.throw("not a changed file");
  });

  it("rejects stale canonical evidence hashes", () => {
    expect(() => validateCodeReviewFindings([{
      severity: "critical",
      origin: "review",
      title: "Stale evidence",
      explanation: "The cited source changed after review.",
      confidence: 1,
      location: { kind: "file", path: "src/example.ts" },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 1,
        endLine: 1,
        contentHash: "0".repeat(64),
      }],
    }], files, 10)).to.throw("stale");
  });

  it("rejects malformed discriminants and location shapes from custom agents", () => {
    const valid = {
      severity: "medium",
      origin: "review",
      title: "Grounded issue",
      explanation: "The changed value is incorrect.",
      confidence: 0.9,
      location: { kind: "inline", path: "src/example.ts", side: "RIGHT", line: 9 },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 9,
        endLine: 9,
        contentHash: files[0].headContentHash,
      }],
    };
    for (const malformed of [
      { ...valid, severity: "urgent" },
      { ...valid, origin: "tool" },
      { ...valid, location: { kind: "inline", path: "src/example.ts", side: "LEFT", line: 9 } },
      { ...valid, location: { kind: "general", path: "src/example.ts" } },
      { ...valid, evidence: [{ ...valid.evidence[0], revision: "working-tree" }] },
    ]) {
      expect(() => validateCodeReviewFindings([malformed] as never, files, 10)).to.throw(CodeReviewSemanticValidationError);
    }
  });

  it("classifies null and primitive custom-agent findings as semantic shape failures", () => {
    for (const malformed of [null, 42, "finding"]) {
      let thrown: unknown;
      try {
        validateCodeReviewFindings([malformed] as never, files, 10);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).to.be.instanceOf(CodeReviewSemanticValidationError);
      expect((thrown as CodeReviewSemanticValidationError).validationCode).to.equal("finding_shape");
    }
  });

  it("preserves an exact bounded suggestion on contiguous introduced lines", () => {
    const [finding] = validateCodeReviewFindings([{
      severity: "medium",
      origin: "review",
      title: "Use the corrected values",
      explanation: "Both newly added values are incorrect.",
      confidence: 0.9,
      location: { kind: "inline", path: "src/example.ts", side: "RIGHT", startLine: 9, line: 10 },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 9,
        endLine: 10,
        contentHash: files[0].headContentHash,
      }],
      suggestion: { replacement: "fixed one\nfixed two" },
    }], files, 10);
    expect(finding?.suggestion?.replacement).to.equal("fixed one\nfixed two");
  });

  it("collapses a mixed context and introduced range to its introduced end line", () => {
    const [finding] = validateCodeReviewFindings([{
      severity: "medium",
      origin: "review",
      title: "Use the corrected value",
      explanation: "The newly added value is incorrect.",
      confidence: 0.9,
      location: {
        kind: "inline",
        path: "src/example.ts",
        side: "RIGHT",
        startLine: 8,
        line: 9,
      },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 8,
        endLine: 9,
        contentHash: files[0].headContentHash,
      }],
      suggestion: { replacement: "fixed value" },
    }], files, 10);
    expect(finding?.location).to.deep.equal({
      kind: "inline",
      path: "src/example.ts",
      side: "RIGHT",
      line: 9,
    });
    expect(finding).to.not.have.property("suggestion");
  });

  it("drops an invalid suggestion without dropping its grounded finding", () => {
    const [finding] = validateCodeReviewFindings([{
      severity: "medium",
      origin: "review",
      title: "Use the corrected value",
      explanation: "The newly added value is incorrect.",
      confidence: 0.9,
      location: { kind: "inline", path: "src/example.ts", side: "RIGHT", line: 9 },
      evidence: [{
        path: "src/example.ts",
        revision: "head",
        startLine: 9,
        endLine: 9,
        contentHash: files[0].headContentHash,
      }],
      suggestion: { replacement: "x".repeat(8_193) },
    }], files, 10);
    expect(finding).to.not.have.property("suggestion");
  });
});
