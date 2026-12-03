import { expect } from "chai";
import type { ProposedCodeReviewFinding } from "./CodeReviewFinding.js";
import { computeCodeReviewFindingFingerprint } from "./CodeReviewFinding.js";

describe("CodeReviewFinding", () => {
  it("distinguishes file and general findings by canonical evidence identity", () => {
    const first = finding("file", "src/a.ts", 1);
    const second = finding("file", "src/a.ts", 2);
    const generalFirst = finding("general", undefined, 1);
    const generalSecond = finding("general", undefined, 2);

    expect(computeCodeReviewFindingFingerprint("review-1", first))
      .to.not.equal(computeCodeReviewFindingFingerprint("review-1", second));
    expect(computeCodeReviewFindingFingerprint("review-1", generalFirst))
      .to.not.equal(computeCodeReviewFindingFingerprint("review-1", generalSecond));
  });

  it("keeps inline identity stable when supporting evidence order changes", () => {
    const first = finding("inline", "src/a.ts", 1);
    const second = Object.freeze({
      ...first,
      evidence: Object.freeze([...first.evidence].reverse()),
    });

    expect(computeCodeReviewFindingFingerprint("review-1", first))
      .to.equal(computeCodeReviewFindingFingerprint("review-1", second));
  });

  it("encodes delimiter-containing evidence paths without collisions", () => {
    const first = finding("general", undefined, 1);
    const second = Object.freeze({
      ...first,
      evidence: Object.freeze([Object.freeze({
        ...first.evidence[0],
        path: `${first.evidence[0]?.path}|src:other.ts`,
      })]),
    });

    expect(computeCodeReviewFindingFingerprint("review-1", first))
      .to.not.equal(computeCodeReviewFindingFingerprint("review-1", second));
  });

  it("encodes location paths and titles structurally without delimiter collisions", () => {
    const first = Object.freeze({
      ...finding("file", "src/a.ts", 1),
      title: "Review\nboundary",
    });
    const second = Object.freeze({
      ...finding("file", "src/a.ts\n\n\n\nreview", 1),
      title: "boundary",
    });

    expect(computeCodeReviewFindingFingerprint("review-1", first))
      .to.not.equal(computeCodeReviewFindingFingerprint("review-1", second));
  });
});

function finding(
  kind: ProposedCodeReviewFinding["location"]["kind"],
  path: string | undefined,
  startLine: number,
): ProposedCodeReviewFinding {
  return Object.freeze({
    severity: "medium",
    origin: "review",
    title: "Shared title",
    explanation: "A grounded defect.",
    confidence: 0.9,
    location: kind === "inline"
      ? Object.freeze({ kind, path, side: "RIGHT", line: 3 })
      : Object.freeze({ kind, ...(path ? { path } : {}) }),
    evidence: Object.freeze([
      Object.freeze({
        path: "src/evidence.ts",
        revision: "head",
        startLine,
        endLine: startLine,
        contentHash: "a".repeat(64),
      }),
      Object.freeze({
        path: "src/context.ts",
        revision: "base",
        startLine: 4,
        endLine: 4,
        contentHash: "b".repeat(64),
      }),
    ]),
  });
}
