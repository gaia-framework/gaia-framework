import type { CodeReviewEvidenceFile } from "../../../src/modules/code-review/application/ports/CodeReviewAgent.js";
import { computeCanonicalSourceHash } from "../../../src/modules/code-review/domain/services/CodeReviewFindingValidator.js";

export function createCanonicalEvalEvidence(
  files: readonly CodeReviewEvidenceFile[],
): readonly CodeReviewEvidenceFile[] {
  return Object.freeze(files.map(file => Object.freeze({
    ...file,
    baseContentHash: file.baseContent === undefined
      ? undefined
      : computeCanonicalSourceHash(file.baseContent),
    headContentHash: file.headContent === undefined
      ? undefined
      : computeCanonicalSourceHash(file.headContent),
  })));
}
