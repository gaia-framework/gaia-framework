import { createHash } from "node:crypto";

export type CodeReviewSeverity = "low" | "medium" | "high" | "critical";
export type CodeReviewFindingOrigin = "review" | "verifier";

export interface CodeReviewFindingLocation {
  readonly kind: "inline" | "file" | "general";
  readonly path?: string;
  readonly side?: "LEFT" | "RIGHT";
  readonly line?: number;
  readonly startLine?: number;
}

export interface CodeReviewFindingEvidence {
  readonly path: string;
  readonly revision: "base" | "head";
  readonly startLine: number;
  readonly endLine: number;
  readonly contentHash: string;
}

export interface CodeReviewSuggestion {
  readonly replacement: string;
}

export interface ProposedCodeReviewFinding {
  readonly severity: CodeReviewSeverity;
  readonly origin: CodeReviewFindingOrigin;
  readonly title: string;
  readonly explanation: string;
  readonly confidence: number;
  readonly location: CodeReviewFindingLocation;
  readonly evidence: readonly CodeReviewFindingEvidence[];
  readonly suggestion?: CodeReviewSuggestion;
}

export function computeCodeReviewFindingFingerprint(
  reviewId: string,
  finding: ProposedCodeReviewFinding,
): string {
  const evidenceIdentity = finding.location.kind === "inline"
    ? ""
    : JSON.stringify(finding.evidence
      .map(evidence => [
        evidence.path,
        evidence.revision,
        evidence.startLine,
        evidence.endLine,
        evidence.contentHash,
      ])
      .sort(compareEvidenceIdentity));
  const normalized = JSON.stringify([
    reviewId,
    finding.severity,
    finding.location.kind,
    finding.location.path ?? "",
    String(finding.location.side ?? ""),
    String(finding.location.startLine ?? finding.location.line ?? ""),
    String(finding.location.line ?? ""),
    finding.title.trim().toLocaleLowerCase("en-US"),
    evidenceIdentity,
  ]);
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

function compareEvidenceIdentity(
  left: readonly (string | number)[],
  right: readonly (string | number)[],
): number {
  const leftEncoded = JSON.stringify(left);
  const rightEncoded = JSON.stringify(right);
  if (leftEncoded < rightEncoded) {
    return -1;
  }
  if (leftEncoded > rightEncoded) {
    return 1;
  }
  return 0;
}

export function validateProposedFinding(
  finding: ProposedCodeReviewFinding,
  validateSuggestion = true,
): void {
  if (!isRecord(finding)) throw new Error("Finding is invalid");
  if (!["low", "medium", "high", "critical"].includes(finding.severity)) {
    throw new Error("Finding severity is invalid");
  }
  if (!["review", "verifier"].includes(finding.origin)) {
    throw new Error("Finding origin is invalid");
  }
  if (!isRecord(finding.location)
    || !["inline", "file", "general"].includes(finding.location.kind)) {
    throw new Error("Finding location kind is invalid");
  }
  if (typeof finding.title !== "string"
    || !finding.title.trim()
    || finding.title.length > 160) {
    throw new Error("Finding title is invalid");
  }
  if (typeof finding.explanation !== "string"
    || !finding.explanation.trim()
    || finding.explanation.length > 4_000) {
    throw new Error("Finding explanation is invalid");
  }
  if (!Number.isFinite(finding.confidence) || finding.confidence < 0 || finding.confidence > 1) {
    throw new Error("Finding confidence must be between zero and one");
  }
  if (!Array.isArray(finding.evidence)
    || finding.evidence.length < 1
    || finding.evidence.length > 8) {
    throw new Error("Finding must cite between one and eight evidence ranges");
  }
  if (finding.location.kind !== "general" && !finding.location.path?.trim()) {
    throw new Error("Located findings require a changed file path");
  }
  if (finding.location.kind === "general"
    && (finding.location.path !== undefined
      || finding.location.side !== undefined
      || finding.location.line !== undefined
      || finding.location.startLine !== undefined)) {
    throw new Error("General findings cannot include a source location");
  }
  if (finding.location.kind === "file"
    && (finding.location.side !== undefined
      || finding.location.line !== undefined
      || finding.location.startLine !== undefined)) {
    throw new Error("File findings cannot include line coordinates");
  }
  if (finding.location.kind === "inline") {
    if (finding.location.side !== "RIGHT"
      || !Number.isSafeInteger(finding.location.line)
      || finding.location.line! < 1
      || (finding.location.startLine !== undefined
        && (!Number.isSafeInteger(finding.location.startLine)
          || finding.location.startLine < 1
          || finding.location.startLine > finding.location.line!))) {
      throw new Error("Inline finding location is invalid");
    }
  }
  for (const evidence of finding.evidence) {
    if (!isRecord(evidence)
      || typeof evidence.path !== "string"
      || !evidence.path.trim()
      || typeof evidence.revision !== "string"
      || !["base", "head"].includes(evidence.revision)
      || typeof evidence.startLine !== "number"
      || !Number.isSafeInteger(evidence.startLine)
      || typeof evidence.endLine !== "number"
      || !Number.isSafeInteger(evidence.endLine)
      || evidence.startLine < 1
      || evidence.endLine < evidence.startLine
      || typeof evidence.contentHash !== "string"
      || !/^[a-f0-9]{64}$/i.test(evidence.contentHash)) {
      throw new Error("Finding evidence is invalid");
    }
  }
  if (validateSuggestion
    && finding.suggestion !== undefined
    && (!isRecord(finding.suggestion)
      || typeof finding.suggestion.replacement !== "string"
      || finding.location.kind !== "inline")) {
    throw new Error("Code-review suggestions require an inline location");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
