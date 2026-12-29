import { createHash } from "node:crypto";
import {
  CodeReviewSemanticValidationError,
} from "../errors/CodeReviewSemanticValidationError.js";
import {
  validateProposedFinding,
  type ProposedCodeReviewFinding,
} from "../models/CodeReviewFinding.js";
import type { CodeReviewEvidenceFile } from "../models/CodeReviewEvidence.js";

export function validateCodeReviewFindings(
  findings: readonly ProposedCodeReviewFinding[],
  files: readonly CodeReviewEvidenceFile[],
  maximumFindings: number,
  maximumSuggestionLines = 20,
  maximumSuggestionBytes = 8_192,
): readonly ProposedCodeReviewFinding[] {
  if (!Array.isArray(findings)) {
    throw new CodeReviewSemanticValidationError("finding_shape", "Code-review findings are invalid");
  }
  if (findings.length > maximumFindings) {
    throw new CodeReviewSemanticValidationError("finding_shape", "Code-review finding limit exceeded");
  }
  const fileMap = new Map(files.map(file => [file.path, file]));
  const accepted = findings.map(finding => {
    assertNormalizableFinding(finding);
    const normalizedFinding = normalizePublicationLocation(finding, fileMap);
    try {
      validateProposedFinding(normalizedFinding, false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Code-review finding shape is invalid";
      throw new CodeReviewSemanticValidationError(
        classifyFindingValidationCode(message),
        message,
        { cause: error },
      );
    }
    validateLocation(normalizedFinding, fileMap);
    validateEvidence(normalizedFinding, fileMap);
    return freezeFinding(sanitizeSuggestion(
      normalizedFinding,
      fileMap,
      maximumSuggestionLines,
      maximumSuggestionBytes,
    ));
  });
  return Object.freeze(accepted);
}

function assertNormalizableFinding(
  finding: ProposedCodeReviewFinding,
): asserts finding is ProposedCodeReviewFinding {
  if (typeof finding !== "object"
    || finding === null
    || Array.isArray(finding)
    || typeof finding.location !== "object"
    || finding.location === null
    || Array.isArray(finding.location)) {
    throw new CodeReviewSemanticValidationError(
      "finding_shape",
      "Code-review finding shape is invalid",
    );
  }
}

function normalizePublicationLocation(
  finding: ProposedCodeReviewFinding,
  files: ReadonlyMap<string, CodeReviewEvidenceFile>,
): ProposedCodeReviewFinding {
  if (!isInlineLocationCandidate(finding.location)) return finding;
  const file = files.get(finding.location.path);
  if (!file) {
    throw new CodeReviewSemanticValidationError(
      "finding_location",
      "Finding location is not a changed file",
    );
  }
  const source = finding.location.side === "LEFT" ? file.baseContent : file.headContent;
  if (source === undefined || finding.location.line > normalizeLines(source).length) {
    throw new CodeReviewSemanticValidationError(
      "finding_location",
      "Inline finding range exceeds canonical source",
    );
  }
  if (finding.location.side === "LEFT") {
    return toFileFinding(finding);
  }
  const introducedLines = parseIntroducedLines(file.patch);
  if (!introducedLines.has(finding.location.line)) {
    return toFileFinding(finding);
  }
  if (finding.location.startLine === undefined
    || isIntroducedRange(
      introducedLines,
      finding.location.startLine,
      finding.location.line,
    )) {
    return finding;
  }
  return withoutSuggestion({
    ...finding,
    location: {
      kind: "inline",
      path: finding.location.path,
      side: "RIGHT",
      line: finding.location.line,
    },
  });
}

function isInlineLocationCandidate(
  location: ProposedCodeReviewFinding["location"],
): location is ProposedCodeReviewFinding["location"] & {
  readonly kind: "inline";
  readonly path: string;
  readonly side: "LEFT" | "RIGHT";
  readonly line: number;
} {
  if (location?.kind !== "inline"
    || typeof location.path !== "string"
    || (location.side !== "LEFT" && location.side !== "RIGHT")
    || !Number.isSafeInteger(location.line)
    || location.line! < 1) {
    return false;
  }
  return location.startLine === undefined
    || (Number.isSafeInteger(location.startLine)
      && location.startLine >= 1
      && location.startLine <= location.line!);
}

function isIntroducedRange(
  introducedLines: ReadonlySet<number>,
  startLine: number,
  endLine: number,
): boolean {
  for (let line = startLine; line <= endLine; line += 1) {
    if (!introducedLines.has(line)) return false;
  }
  return true;
}

function toFileFinding(finding: ProposedCodeReviewFinding): ProposedCodeReviewFinding {
  return withoutSuggestion({
    ...finding,
    location: {
      kind: "file",
      path: finding.location.path,
    },
  });
}

function withoutSuggestion(finding: ProposedCodeReviewFinding): ProposedCodeReviewFinding {
  if (!finding.suggestion) return finding;
  const { suggestion: _suggestion, ...without } = finding;
  return without;
}

function classifyFindingValidationCode(
  message: string,
): "finding_evidence" | "finding_location" | "finding_shape" {
  switch (message) {
    case "Finding location kind is invalid":
    case "Located findings require a changed file path":
    case "General findings cannot include a source location":
    case "File findings cannot include line coordinates":
    case "Inline finding location is invalid":
      return "finding_location";
    case "Finding must cite between one and eight evidence ranges":
    case "Finding evidence is invalid":
      return "finding_evidence";
    default:
      return "finding_shape";
  }
}

function validateLocation(
  finding: ProposedCodeReviewFinding,
  files: ReadonlyMap<string, CodeReviewEvidenceFile>,
): void {
  if (finding.location.kind === "general") return;
  const file = files.get(finding.location.path ?? "");
  if (!file) {
    throw new CodeReviewSemanticValidationError(
      "finding_location",
      "Finding location is not a changed file",
    );
  }
  if (finding.location.kind === "file") return;
  if (finding.location.side !== "RIGHT") {
    throw new CodeReviewSemanticValidationError(
      "finding_location",
      "Inline finding must use the right side",
    );
  }
  const line = finding.location.line;
  if (!line || !Number.isInteger(line) || line < 1) {
    throw new CodeReviewSemanticValidationError(
      "finding_location",
      "Inline finding line is invalid",
    );
  }
  const introducedLines = parseIntroducedLines(file.patch);
  if (!introducedLines.has(line)) {
    throw new CodeReviewSemanticValidationError(
      "finding_location",
      "Inline finding must point to an introduced diff line",
    );
  }
  if (finding.location.startLine !== undefined) {
    if (!Number.isInteger(finding.location.startLine)
      || finding.location.startLine < 1
      || finding.location.startLine > line) {
      throw new CodeReviewSemanticValidationError(
        "finding_location",
        "Inline finding start line is invalid",
      );
    }
    for (let candidate = finding.location.startLine; candidate <= line; candidate += 1) {
      if (!introducedLines.has(candidate)) {
        throw new CodeReviewSemanticValidationError(
          "finding_location",
          "Inline finding range must contain only introduced diff lines",
        );
      }
    }
  }
}

function sanitizeSuggestion(
  finding: ProposedCodeReviewFinding,
  files: ReadonlyMap<string, CodeReviewEvidenceFile>,
  maximumLines: number,
  maximumBytes: number,
): ProposedCodeReviewFinding {
  if (!finding.suggestion) return finding;
  try {
    if (finding.location.kind !== "inline") throw new Error("Suggestion location is not inline");
    const file = files.get(finding.location.path ?? "");
    const endLine = finding.location.line;
    const startLine = finding.location.startLine ?? endLine;
    if (!file?.headContent || !endLine || !startLine) throw new Error("Suggestion source is unavailable");
    if (endLine - startLine + 1 > maximumLines) throw new Error("Suggestion range is too large");
    const replacement = finding.suggestion.replacement.replace(/\r\n?/g, "\n");
    const replacementLines = replacement ? replacement.split("\n") : [];
    if (replacementLines.length > maximumLines) throw new Error("Suggestion replacement is too large");
    if (Buffer.byteLength(replacement, "utf8") > maximumBytes
      || replacement.includes("\0")
      || hasUnpairedSurrogate(replacement)) {
      throw new Error("Suggestion replacement is invalid");
    }
    const sourceLines = normalizeLines(file.headContent);
    if (endLine > sourceLines.length) throw new Error("Suggestion range exceeds canonical source");
    const updated = [
      ...sourceLines.slice(0, startLine - 1),
      ...replacementLines,
      ...sourceLines.slice(endLine),
    ].join("\n");
    if (hasUnpairedSurrogate(updated)) throw new Error("Suggestion creates invalid text");
    return Object.freeze({ ...finding, suggestion: Object.freeze({ replacement }) });
  } catch {
    const { suggestion: _ignored, ...withoutSuggestion } = finding;
    return withoutSuggestion;
  }
}

function validateEvidence(
  finding: ProposedCodeReviewFinding,
  files: ReadonlyMap<string, CodeReviewEvidenceFile>,
): void {
  for (const evidence of finding.evidence) {
    const file = files.get(evidence.path);
    if (!file) {
      throw new CodeReviewSemanticValidationError(
        "finding_evidence",
        "Finding evidence is not in the work unit",
      );
    }
    const content = evidence.revision === "base" ? file.baseContent : file.headContent;
    if (content === undefined) {
      throw new CodeReviewSemanticValidationError(
        "finding_evidence",
        "Finding evidence revision is unavailable",
      );
    }
    const lines = normalizeLines(content);
    if (!Number.isInteger(evidence.startLine)
      || !Number.isInteger(evidence.endLine)
      || evidence.startLine < 1
      || evidence.endLine < evidence.startLine
      || evidence.endLine > lines.length) {
      throw new CodeReviewSemanticValidationError(
        "finding_evidence",
        "Finding evidence range is invalid",
      );
    }
    const expectedHash = evidence.revision === "base" ? file.baseContentHash : file.headContentHash;
    if (!expectedHash || evidence.contentHash !== expectedHash) {
      throw new CodeReviewSemanticValidationError(
        "finding_evidence",
        "Finding evidence hash is stale",
      );
    }
  }
}

export function parseIntroducedLines(patch: string | undefined): ReadonlySet<number> {
  const lines = new Set<number>();
  if (!patch) return lines;
  let rightLine = 0;
  for (const patchLine of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(patchLine);
    if (header) {
      rightLine = Number(header[1]);
      continue;
    }
    if (rightLine === 0 || patchLine.startsWith(String.raw`\ No newline`)) continue;
    if (patchLine.startsWith("+")) {
      lines.add(rightLine);
      rightLine += 1;
    } else if (!patchLine.startsWith("-")) {
      rightLine += 1;
    }
  }
  return lines;
}

export function computeCanonicalSourceHash(content: string): string {
  return createHash("sha256").update(content.replace(/\r\n?/g, "\n"), "utf8").digest("hex");
}

function normalizeLines(content: string): string[] {
  const normalized = content.replace(/\r\n?/g, "\n");
  if (!normalized) return [];
  return (normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized).split("\n");
}

function freezeFinding(finding: ProposedCodeReviewFinding): ProposedCodeReviewFinding {
  const frozen = {
    ...finding,
    location: Object.freeze({ ...finding.location }),
    evidence: Object.freeze(finding.evidence.map(item => Object.freeze({ ...item }))),
    ...(finding.suggestion ? { suggestion: Object.freeze({ ...finding.suggestion }) } : {}),
  };
  if (!finding.suggestion) delete (frozen as { suggestion?: unknown }).suggestion;
  return Object.freeze(frozen);
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.codePointAt(index)!;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return true;
    if (codePoint > 0xffff) index += 1;
  }
  return false;
}
