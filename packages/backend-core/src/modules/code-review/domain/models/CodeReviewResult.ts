import { createHash } from "node:crypto";
import {
  CodeReviewSemanticValidationError,
} from "../errors/CodeReviewSemanticValidationError.js";

export interface CodeReviewRepositoryInstruction {
  readonly path: string;
  readonly content: string;
  readonly contentHash: string;
}

export interface CodeReviewFileSummary {
  readonly path: string;
  readonly summary: string;
  readonly instructionPaths: readonly string[];
  readonly instructionBundleHash: string;
}

export interface CodeReviewWorkUnitSummary {
  readonly overview: string;
  readonly changes: readonly string[];
}

export const CODE_REVIEW_REPORT_VERSION = 1;
export const MAXIMUM_CODE_REVIEW_FILE_SUMMARY_CHARACTERS = 300;
export const MAXIMUM_CODE_REVIEW_OVERVIEW_CHARACTERS = 1_200;
export const MAXIMUM_CODE_REVIEW_CHANGE_CHARACTERS = 300;
export const MINIMUM_CODE_REVIEW_CHANGES = 1;
export const MAXIMUM_CODE_REVIEW_CHANGES = 12;

export function computeInstructionBundleHash(
  instructions: readonly CodeReviewRepositoryInstruction[],
): string {
  const hash = createHash("sha256");
  for (const instruction of instructions) {
    const canonicalContentHash = createHash("sha256").update(instruction.content, "utf8").digest("hex");
    if (instruction.contentHash !== canonicalContentHash) {
      throw new Error("Repository instruction content hash does not match its canonical content");
    }
    hash.update(instruction.path, "utf8").update("\0");
    hash.update(canonicalContentHash, "utf8").update("\0");
  }
  return hash.digest("hex");
}

export function validateCodeReviewFileSummaries(
  summaries: readonly { path: string; summary: string }[],
  expectedPaths: readonly string[],
): readonly { path: string; summary: string }[] {
  if (summaries.length !== expectedPaths.length) {
    throw new CodeReviewSemanticValidationError(
      "file_summary_coverage",
      "Code-review file summaries do not cover the complete work unit",
    );
  }
  const expected = new Set(expectedPaths);
  const seen = new Set<string>();
  const normalized: { path: string; summary: string }[] = [];
  for (let index = 0; index < summaries.length; index += 1) {
    if (!(index in summaries)) {
      throw new CodeReviewSemanticValidationError(
        "file_summary_coverage",
        "Code-review file summaries contain a missing item",
      );
    }
    const item = summaries[index]!;
    const path = item.path;
    const summary = item.summary.trim();
    if (!expected.has(path) || seen.has(path)) {
      throw new CodeReviewSemanticValidationError(
        "file_summary_coverage",
        "Code-review file summaries contain an unknown or duplicate path",
      );
    }
    if (!summary || summary.length > MAXIMUM_CODE_REVIEW_FILE_SUMMARY_CHARACTERS) {
      throw new CodeReviewSemanticValidationError(
        "file_summary_content",
        "Code-review file summary is invalid",
      );
    }
    seen.add(path);
    normalized.push(Object.freeze({ path, summary }));
  }
  return Object.freeze(normalized);
}

export function validateCodeReviewWorkUnitSummary(
  summary: CodeReviewWorkUnitSummary,
): CodeReviewWorkUnitSummary {
  const overview = summary.overview.trim();
  if (!overview || overview.length > MAXIMUM_CODE_REVIEW_OVERVIEW_CHARACTERS) {
    throw new CodeReviewSemanticValidationError(
      "work_unit_summary",
      "Code-review work-unit overview is invalid",
    );
  }
  if (summary.changes.length < 1 || summary.changes.length > MAXIMUM_CODE_REVIEW_CHANGES) {
    throw new CodeReviewSemanticValidationError(
      "work_unit_summary",
      "Code-review work-unit changes are invalid",
    );
  }
  const changes: string[] = [];
  for (let index = 0; index < summary.changes.length; index += 1) {
    if (!(index in summary.changes)) {
      throw new CodeReviewSemanticValidationError(
        "work_unit_summary",
        "Code-review work-unit changes contain a missing item",
      );
    }
    const change = summary.changes[index]!;
    const normalized = change.trim();
    if (!normalized || normalized.length > MAXIMUM_CODE_REVIEW_CHANGE_CHARACTERS) {
      throw new CodeReviewSemanticValidationError(
        "work_unit_summary",
        "Code-review work-unit change is invalid",
      );
    }
    changes.push(normalized);
  }
  return Object.freeze({ overview, changes: Object.freeze(changes) });
}
