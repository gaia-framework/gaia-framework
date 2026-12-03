import type { CodeReviewRepositoryInstruction } from "./CodeReviewResult.js";

export interface CodeReviewEvidenceFile {
  readonly path: string;
  readonly status: string;
  readonly patch?: string;
  readonly baseContent?: string;
  readonly headContent?: string;
  readonly baseContentHash?: string;
  readonly headContentHash?: string;
  readonly repositoryInstructions?: readonly CodeReviewRepositoryInstruction[];
  readonly patchComplete?: boolean;
  /** Full canonical source remains server-side while only a complete patch is sent to the model. */
  readonly reviewSourceMode?: "full-source" | "patch-only";
}
