import { createHash } from "node:crypto";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";
import type { PersistedCodeReviewWorkUnit } from "../../domain/ports/CodeReviewRepository.js";
import type {
  CodeReviewAgent,
  CodeReviewEvidenceFile,
} from "../ports/CodeReviewAgent.js";

export interface PlannedCodeReviewWorkUnit {
  readonly persisted: PersistedCodeReviewWorkUnit;
  readonly files: readonly CodeReviewEvidenceFile[];
}

export function boundCodeReviewEvidenceToUnitBudget(input: {
  readonly files: readonly CodeReviewEvidenceFile[];
  readonly maximumTokens: number;
  readonly model: string;
  readonly pullRequestTitle: string;
  readonly pullRequestBody: string;
  readonly changedFilePaths: readonly string[];
  readonly agent: Pick<CodeReviewAgent, "estimateReviewInputTokens">;
}): readonly CodeReviewEvidenceFile[] {
  assertPositiveTokenCeiling(input.maximumTokens);
  return Object.freeze(input.files.map(file => {
    const fullSource = Object.freeze({ ...file, reviewSourceMode: "full-source" as const });
    if (estimate(input, [fullSource]) <= input.maximumTokens) return fullSource;
    if (!file.patch || !file.patchComplete) {
      throw new CodeReviewValidationError("A changed file cannot fit in one bounded review unit");
    }
    const bounded = Object.freeze({ ...file, reviewSourceMode: "patch-only" as const });
    if (estimate(input, [bounded]) > input.maximumTokens) {
      throw new CodeReviewValidationError("A changed file patch cannot fit in one bounded review unit");
    }
    return bounded;
  }));
}

export function planCodeReviewWorkUnits(input: {
  readonly reviewId: string;
  readonly files: readonly CodeReviewEvidenceFile[];
  readonly maximumTokens: number;
  readonly maximumFiles: number;
  readonly model: string;
  readonly pullRequestTitle: string;
  readonly pullRequestBody: string;
  readonly changedFilePaths: readonly string[];
  readonly agent: Pick<CodeReviewAgent, "estimateReviewInputTokens">;
}): readonly PlannedCodeReviewWorkUnit[] {
  if (!Number.isSafeInteger(input.maximumFiles) || input.maximumFiles <= 0) {
    throw new CodeReviewValidationError("Code-review work-unit file limit must be a positive integer");
  }
  assertPositiveTokenCeiling(input.maximumTokens);
  if (input.files.length === 0) return Object.freeze([]);
  const result: PlannedCodeReviewWorkUnit[] = [];
  let current: CodeReviewEvidenceFile[] = [];
  const flush = () => {
    if (current.length === 0) return;
    const ordinal = result.length;
    const unitFiles = Object.freeze([...current]);
    result.push(Object.freeze({
      persisted: Object.freeze({
        id: deterministicUnitId(input.reviewId, ordinal),
        ordinal,
        filePaths: Object.freeze(unitFiles.map(file => file.path)),
        status: "pending",
      }),
      files: unitFiles,
    }));
    current = [];
  };

  for (const file of input.files) {
    const singleFileTokens = estimate(input, [file]);
    if (singleFileTokens > input.maximumTokens) {
      throw new CodeReviewValidationError("A changed file cannot fit in one bounded review unit");
    }
    const candidate = [...current, file];
    if (current.length > 0 && (candidate.length > input.maximumFiles
      || estimate(input, candidate) > input.maximumTokens)) {
      flush();
    }
    current.push(file);
  }
  flush();
  return Object.freeze(result);
}

function estimate(
  input: {
    readonly agent: Pick<CodeReviewAgent, "estimateReviewInputTokens">;
    readonly model: string;
    readonly pullRequestTitle: string;
    readonly pullRequestBody: string;
    readonly changedFilePaths: readonly string[];
  },
  files: readonly CodeReviewEvidenceFile[],
): number {
  const estimate = input.agent.estimateReviewInputTokens({
    pullRequestTitle: input.pullRequestTitle,
    pullRequestBody: input.pullRequestBody,
    changedFilePaths: input.changedFilePaths,
    files,
  }, input.model);
  if (!Number.isSafeInteger(estimate) || estimate < 0) {
    throw new CodeReviewValidationError(
      "Code-review work-unit token estimate must be a non-negative safe integer",
    );
  }
  return estimate;
}

function assertPositiveTokenCeiling(maximumTokens: number): void {
  if (!Number.isSafeInteger(maximumTokens) || maximumTokens <= 0) {
    throw new CodeReviewValidationError("Code-review work-unit token limit must be a positive integer");
  }
}

function deterministicUnitId(reviewId: string, ordinal: number): string {
  const hash = createHash("sha256").update(`${reviewId}:${ordinal}`, "utf8").digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
