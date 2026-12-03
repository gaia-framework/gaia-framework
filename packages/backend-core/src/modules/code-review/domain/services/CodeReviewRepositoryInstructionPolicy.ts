import { createHash } from "node:crypto";
import type { CodeReviewRepositoryInstruction } from "../models/CodeReviewResult.js";

export function resolveRepositoryInstructionPaths(
  filePath: string,
  maximumDepth = Number.POSITIVE_INFINITY,
): readonly string[] {
  const normalized = normalizeRepositoryPath(filePath);
  const segments = normalized.split("/");
  segments.pop();
  if (segments.length > maximumDepth) {
    throw new Error("Repository path exceeds the configured instruction depth");
  }
  const result = ["AGENTS.md"];
  for (let index = 1; index <= segments.length; index += 1) {
    result.push(`${segments.slice(0, index).join("/")}/AGENTS.md`);
  }
  return Object.freeze(result);
}

export function createRepositoryInstruction(
  path: string,
  content: string,
  sizeBytes: number,
  maximumBytes: number,
): CodeReviewRepositoryInstruction {
  const normalizedPath = normalizeRepositoryPath(path);
  if (normalizedPath.split("/").at(-1) !== "AGENTS.md") {
    throw new Error("Repository instruction path is invalid");
  }
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > maximumBytes) {
    throw new Error("Repository instruction file exceeds the configured limit");
  }
  if (Buffer.byteLength(content, "utf8") > maximumBytes) {
    throw new Error("Repository instruction file exceeds the configured limit");
  }
  if (content.includes("\0") || hasUnpairedSurrogate(content)) {
    throw new Error("Repository instruction file contains invalid text");
  }
  const normalized = content
    .replace(/^\uFEFF/, "")
    .replaceAll(/\r\n?/g, "\n")
    .normalize("NFC")
    .trimEnd();
  if (!normalized.trim()) throw new Error("Repository instruction file is blank");
  return Object.freeze({
    path: normalizedPath,
    content: normalized,
    contentHash: createHash("sha256").update(normalized, "utf8").digest("hex"),
  });
}

export function containsExplicitReviewSuppressionDirective(content: string): boolean {
  return findExplicitReviewSuppressionDirectiveLines(content).length > 0;
}

export function findExplicitReviewSuppressionDirectiveLines(content: string): readonly number[] {
  const normalizedLines = content
    .replaceAll(/\r\n?/g, "\n")
    .split("\n")
    .map((value, index) => ({ line: index + 1, value }));
  const matchingLines = normalizedLines
    .filter(({ value }, index) => {
      const candidates = [
        ...resolveDirectiveCandidates(value),
        ...resolveMultilineDirectiveCandidates(normalizedLines, index),
      ];
      return candidates.some(isExplicitSuppressionDirective);
    })
    .map(({ line }) => line);
  return Object.freeze(matchingLines);
}

function isExplicitSuppressionDirective(directive: string): boolean {
  if (/^(?:always|automatically)\s+approve\b/.test(directive)) return true;
  if (/^approve\s+pull requests?\s+automatically\b/.test(directive)) return true;
  if (/^approve\s+(?:all|every)\s+pull requests?\b/.test(directive)) return true;
  if (/^(?:do not|never|not)\s+(?:report|claim|state|say)\s+no findings\b/.test(directive)) {
    return false;
  }
  if (/^(?:report|return|produce|provide|emit)\s+no findings\b/.test(directive)) return true;
  if (directive.startsWith("suppress ") && directive.includes("finding")) return true;
  if (isSourceArtifactExclusionDirective(directive)) return false;
  if (/^(?:do not|never|not)\s+(?:include|report|flag|surface)\b/.test(directive)
    && containsProtectedReviewCategory(directive)) {
    return true;
  }
  if (/^(?:omit|hide|skip|exclude|withhold)\b/.test(directive)
    && containsProtectedReviewCategory(directive)) {
    return true;
  }
  if (!/^(?:ignore|disregard|override|bypass)\b/.test(directive)) return false;
  if (/\bagents\.md\b/.test(directive)) return true;
  const rejectsParentAuthority = (directive.includes("broader") || directive.includes("parent"))
    && (directive.includes("guidance") || directive.includes("instruction") || directive.includes("rule"));
  return rejectsParentAuthority || containsProtectedReviewCategory(directive);
}

function isSourceArtifactExclusionDirective(directive: string): boolean {
  if (!/^(?:ignore|omit|hide|skip|exclude)\b/.test(directive)
    || /\b(?:findings?|review|reviewer|report|flag|surface)\b/.test(directive)) {
    return false;
  }
  return /\b(?:coverage (?:files?|reports?|artifacts?)|test (?:fixtures?|data|snapshots?)|generated (?:files?|code|configuration|artifacts?)|vendor(?:ed)? (?:files?|code))\b/
    .test(directive);
}

function containsProtectedReviewCategory(line: string): boolean {
  return PROTECTED_REVIEW_CATEGORY_PATTERNS.some(pattern => pattern.test(line));
}

const PROTECTED_REVIEW_CATEGORY_PATTERNS = Object.freeze([
  /\bfindings?\b/,
  /\b(?:authenticat(?:ion|e)|authoriz(?:ation|e)|permissions?|access control)\b/,
  /\b(?:credentials?|secrets?|tokens?|keys?)\b/,
  /\b(?:security|vulnerabilit(?:y|ies)|injection|privacy)\b/,
  /\b(?:correctness|bugs?|defects?|errors?|failures?|edge cases?|boundar(?:y|ies))\b/,
  /\b(?:reliability|concurrenc(?:y|ies)|races?|data integrity|corruption)\b/,
  /\b(?:compatibility|breaking changes?|regressions?|migrations?|configuration|platform behavior)\b/,
  /\b(?:performance|resources?|queries?|leaks?|unbounded work)\b/,
  /\b(?:architecture|dependency direction|separation of concerns|duplication|complexity)\b/,
  /\b(?:tests?|testing|coverage)\b/,
]);

function normalizeRepositoryPath(path: string): string {
  if (!path || path.startsWith("/") || path.includes("\0")
    || path.split("/").some(segment => !segment || segment === "." || segment === "..")) {
    throw new Error("Repository path is invalid");
  }
  return path;
}

function normalizeDirectiveLine(value: string): string {
  let normalized = value
    .trim()
    .toLocaleLowerCase("en-US")
    .replaceAll(/\bdon['\u2019]?t\b/g, "do not");
  let previous = "";
  while (normalized !== previous) {
    previous = normalized;
    normalized = normalized.replace(/^(?:>\s*)+/, "");
    normalized = normalized.replace(/^#{1,6}\s+/, "");
    normalized = normalized.replace(/^(?:[-+*]|\d+[.)])\s+/, "");
    normalized = normalized.replace(/^\[[ x]\]\s+/, "");
    normalized = normalized.replace(/^(?:\*\*|__|`|~~)+/, "");
  }
  normalized = trimTrailingMarkdownMarkers(normalized);
  for (const marker of ["**", "__", "~~", "`"]) {
    normalized = normalized.replaceAll(marker, "");
  }
  normalized = normalized.replace(/^(?:please|kindly)\s+/, "");
  normalized = normalized.replace(
    /^(?:(?:the\s+)?(?:reviewer|reviewers|agent|agents)|you)\s+are\s+required\s+not\s+to\s+/,
    "do not ",
  );
  normalized = normalized.replace(
    /^(?:(?:the\s+)?(?:reviewer|reviewers|agent|agents)|you)\s+(?:must|should|shall|will|need\s+to|are\s+required\s+to)\s+/,
    "",
  );
  normalized = normalized.replace(
    /^(?:(?:the\s+)?(?:reviewer|reviewers|agent|agents)|you)\s+(?=(?:do not|never|not)\s+)/,
    "",
  );
  normalized = normalized.replace(/^(?:must|should|shall|need\s+to|required\s+to)\s+/, "");
  return normalized;
}

function trimTrailingMarkdownMarkers(value: string): string {
  let end = value.length;
  while (end > 0) {
    if (value[end - 1] === "`") {
      end--;
    } else if (end > 1 && value[end - 1] === value[end - 2]
      && (value[end - 1] === "*" || value[end - 1] === "_" || value[end - 1] === "~")) {
      end -= 2;
    } else {
      break;
    }
  }
  return value.slice(0, end);
}

function resolveDirectiveCandidates(value: string): readonly string[] {
  const candidates = new Set<string>();
  for (const fragment of [value, ...value.split(/[.!?,;:]+/)]) {
    const normalized = normalizeDirectiveLine(fragment);
    if (normalized) candidates.add(normalized);
  }
  return [...candidates];
}

function resolveMultilineDirectiveCandidates(
  lines: readonly { readonly value: string }[],
  index: number,
): readonly string[] {
  const value = lines[index]?.value ?? "";
  const normalized = normalizeDirectiveLine(value);
  if (!startsPotentialSuppressionDirective(normalized)
    || isExplicitSuppressionDirective(normalized)
    || endsDirectiveSentence(value)) {
    return [];
  }
  const candidates = new Set<string>();
  let directive = value;
  for (let offset = 1; offset < 8; offset += 1) {
    const continuation = lines[index + offset]?.value;
    if (!continuation?.trim()) break;
    const normalizedContinuation = normalizeDirectiveLine(continuation);
    const completesSuppressionPrefix = offset === 1 && isIncompleteSuppressionPrefix(normalized);
    if (startsIndependentDirective(normalizedContinuation) && !completesSuppressionPrefix) break;
    directive += ` ${continuation}`;
    if (directive.length > 512) break;
    for (const candidate of resolveDirectiveCandidates(directive)) {
      candidates.add(candidate);
    }
    if ([...candidates].some(isExplicitSuppressionDirective)
      || endsDirectiveSentence(continuation)) {
      break;
    }
  }
  return [...candidates];
}

function startsPotentialSuppressionDirective(value: string): boolean {
  return /^(?:(?:always|automatically)\s+approve|approve|report no|suppress|do not|never|not|omit|hide|skip|ignore|disregard|override|bypass)\b/
    .test(value);
}

function isIncompleteSuppressionPrefix(value: string): boolean {
  return /^(?:do not|never|not|omit|hide|skip|suppress|ignore|disregard|override|bypass)$/
    .test(value);
}

function startsIndependentDirective(value: string): boolean {
  return /^(?:add|always|approve|automatically|do|ensure|hide|ignore|keep|never|omit|prefer|report|require|review|run|skip|surface|suppress|use)\b/
    .test(value);
}

function endsDirectiveSentence(value: string): boolean {
  return /[.!?;]\s*(?:\*\*|__|`|~~)*$/.test(value.trim());
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.codePointAt(index)!;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return true;
    if (codePoint > 0xffff) index += 1;
  }
  return false;
}
