import { createHash } from "node:crypto";
import type {
  CodeReviewEvidenceMode,
  CodeReviewMode,
  CodeReviewVerifierPolicy,
} from "./CodeReview.js";

export interface CodeReviewSourceLimits {
  readonly maximumChangedFiles: number;
  readonly maximumFileBytes: number;
  readonly maximumFetchedSourceBytes: number;
  readonly maximumChangedLines: number;
  readonly maximumEvidenceTokensPerWorkUnit: number;
  readonly maximumFilesPerWorkUnit: number;
  readonly maximumAgentAttempts: number;
  readonly maximumAgentOutputTokens: number;
  readonly maximumFindings: number;
  readonly maximumInlineComments: number;
  readonly maximumRepositoryInstructionBytes: number;
  readonly maximumRepositoryInstructionTotalBytes: number;
  readonly maximumRepositoryInstructionDepth: number;
  readonly maximumRepositoryInstructionCandidates: number;
  readonly maximumReportInputTokens: number;
  readonly maximumReviewBodyCharacters: number;
  readonly maximumSuggestionLines: number;
  readonly maximumSuggestionBytes: number;
}

export interface CodeReviewPolicy {
  readonly version: number;
  readonly mode: CodeReviewMode;
  readonly model: string;
  readonly evidenceMode: CodeReviewEvidenceMode;
  readonly verifier: CodeReviewVerifierPolicy;
  readonly limits: CodeReviewSourceLimits;
  readonly generatedPathPatterns: readonly string[];
}

const CODE_REVIEW_SOURCE_LIMIT_KEYS = Object.freeze([
  "maximumChangedFiles",
  "maximumFileBytes",
  "maximumFetchedSourceBytes",
  "maximumChangedLines",
  "maximumEvidenceTokensPerWorkUnit",
  "maximumFilesPerWorkUnit",
  "maximumAgentAttempts",
  "maximumAgentOutputTokens",
  "maximumFindings",
  "maximumInlineComments",
  "maximumRepositoryInstructionBytes",
  "maximumRepositoryInstructionTotalBytes",
  "maximumRepositoryInstructionDepth",
  "maximumRepositoryInstructionCandidates",
  "maximumReportInputTokens",
  "maximumReviewBodyCharacters",
  "maximumSuggestionLines",
  "maximumSuggestionBytes",
] as const satisfies readonly (keyof CodeReviewSourceLimits)[]);

const CODE_REVIEW_POLICY_KEYS = Object.freeze([
  "version",
  "mode",
  "model",
  "evidenceMode",
  "verifier",
  "limits",
  "generatedPathPatterns",
] as const satisfies readonly (keyof CodeReviewPolicy)[]);

export function computeCodeReviewPolicyHash(policy: CodeReviewPolicy): string {
  return createHash("sha256").update(stableSerialize(policy), "utf8").digest("hex");
}

export function computeEffectiveCodeReviewPolicyHash(
  policy: CodeReviewPolicy,
  promptBundleHash: string,
  executionServiceUserId: string,
): string {
  if (!/^[a-f0-9]{64}$/.test(promptBundleHash)) {
    throw new Error("Code-review prompt bundle hash must be a lowercase SHA-256 digest");
  }
  if (!executionServiceUserId.trim()) {
    throw new Error("Code-review execution service user ID must be non-blank");
  }
  return createHash("sha256")
    .update(stableSerialize({ policy, promptBundleHash, executionServiceUserId }), "utf8")
    .digest("hex");
}

export function assertValidCodeReviewPolicy(policy: CodeReviewPolicy): void {
  if (!policy || typeof policy !== "object") throw new Error("Code-review policy must be an object");
  const expectedPolicyKeys = new Set<string>(CODE_REVIEW_POLICY_KEYS);
  for (const name of Object.keys(policy)) {
    if (!expectedPolicyKeys.has(name)) throw new Error(`Unknown code-review policy field ${name}`);
  }
  assertValidCodeReviewPolicyIdentity(policy);
  assertValidCodeReviewLimits(policy.limits);
  assertValidCodeReviewLimitRelationships(policy);
  if (!Array.isArray(policy.generatedPathPatterns)
    || policy.generatedPathPatterns.some(pattern => typeof pattern !== "string" || !pattern.trim())) {
    throw new Error("Code-review generated path patterns must be non-blank strings");
  }
}

function assertValidCodeReviewPolicyIdentity(policy: CodeReviewPolicy): void {
  if (!Number.isSafeInteger(policy.version) || policy.version < 1) {
    throw new Error("Code-review policy version must be a positive integer");
  }
  if (policy.mode !== "advisory" && policy.mode !== "blocking") {
    throw new Error("Code-review mode must be advisory or blocking");
  }
  if (typeof policy.model !== "string" || !policy.model.trim()) {
    throw new Error("Code-review model must not be blank");
  }
  if (policy.evidenceMode !== "refetch") {
    throw new Error("Encrypted code-review snapshots are not available in this release");
  }
  if (policy.verifier !== "disabled"
    && policy.verifier !== "required-for-blocking"
    && policy.verifier !== "always") {
    throw new Error("Code-review verifier policy is invalid");
  }
}

function assertValidCodeReviewLimits(limits: CodeReviewSourceLimits): void {
  if (!limits || typeof limits !== "object" || Array.isArray(limits)) {
    throw new Error("Code-review limits must be an object");
  }
  const expectedLimitKeys = new Set<string>(CODE_REVIEW_SOURCE_LIMIT_KEYS);
  for (const name of Object.keys(limits)) {
    if (!expectedLimitKeys.has(name)) throw new Error(`Unknown code-review limit ${name}`);
  }
  for (const name of CODE_REVIEW_SOURCE_LIMIT_KEYS) {
    const value = limits[name];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
      throw new Error(`Code-review limit ${name} must be a positive integer`);
    }
  }
}

function assertValidCodeReviewLimitRelationships(policy: CodeReviewPolicy): void {
  if (policy.limits.maximumFilesPerWorkUnit > policy.limits.maximumChangedFiles) {
    throw new Error("Code-review work-unit file limit cannot exceed the review file limit");
  }
  if (policy.limits.maximumRepositoryInstructionBytes
    > policy.limits.maximumRepositoryInstructionTotalBytes) {
    throw new Error("Code-review instruction file limit cannot exceed the aggregate limit");
  }
  if (policy.limits.maximumInlineComments > 50) {
    throw new Error("Code-review inline comment limit cannot exceed GitHub's grouped review limit");
  }
  if (policy.limits.maximumReviewBodyCharacters > 65_535) {
    throw new Error("Code-review body limit exceeds GitHub's supported maximum");
  }
  if (policy.mode === "blocking" && policy.verifier === "disabled") {
    throw new Error("Blocking code review requires finding verification");
  }
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort((left, right) => left.localeCompare(right)).map(key =>
      `${JSON.stringify(key)}:${stableSerialize(record[key])}`,
    ).join(",")}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("Code-review policy contains an unserializable value");
  return serialized;
}
