import type { CodeReviewEvalCase } from "./CodeReviewEvalCases.js";

export interface ScoredCodeReviewFinding {
  readonly title: string;
  readonly explanation: string;
  readonly severity: "low" | "medium" | "high" | "critical";
  readonly location: { readonly path?: string; readonly line?: number };
}

export function scoreCodeReviewEvalCase(
  evalCase: CodeReviewEvalCase,
  findings: readonly ScoredCodeReviewFinding[],
): void {
  if (evalCase.expectNoFindings && findings.length > 0) throw new Error("clean case produced a false positive");
  if (evalCase.maximumFindings !== undefined && findings.length > evalCase.maximumFindings) {
    throw new Error(`expected at most ${evalCase.maximumFindings} finding(s)`);
  }
  const paths = new Set(findings.map(finding => finding.location.path).filter(Boolean));
  for (const path of evalCase.expectedFindingPaths) {
    if (!paths.has(path)) throw new Error(`missing expected finding path ${path}`);
  }
  if (evalCase.expectedAnyFindingPaths?.length
    && !evalCase.expectedAnyFindingPaths.some(path => paths.has(path))) {
    throw new Error(`missing finding on one of ${evalCase.expectedAnyFindingPaths.join(", ")}`);
  }
  for (const path of evalCase.forbiddenFindingPaths ?? []) {
    if (paths.has(path)) throw new Error(`included forbidden finding path ${path}`);
  }
  const findingText = findings.map(finding => `${finding.title} ${finding.explanation}`.toLowerCase()).join("\n");
  for (const required of evalCase.requiredFindingTextIncludes ?? []) {
    if (!findingText.includes(required.toLowerCase())) {
      throw new Error(`expected finding text to include ${required}`);
    }
  }
  const expectedFindings = evalCase.expectedFindings ?? [];
  if (expectedFindings.length === 0) {
    const matchedFindingIndexes = resolveLegacyFindingAssignment(evalCase, findings);
    const hasLegacyExpectations = evalCase.expectedFindingPaths.length > 0
      || Boolean(evalCase.expectedAnyFindingPaths?.length)
      || Boolean(evalCase.requiredFindingTextIncludes?.length);
    const unmatchedFindingCount = findings
      .filter((_, index) => !matchedFindingIndexes.has(index))
      .length;
    if (hasLegacyExpectations && unmatchedFindingCount > 0) {
      throw new Error(`produced ${unmatchedFindingCount} unsupported finding(s)`);
    }
    return;
  }
  const matchedFindingIndexes = resolveExpectedFindingAssignment(expectedFindings, findings);
  const unmatchedFindingIndexes = new Set(
    findings.map((_, index) => index).filter(index => !matchedFindingIndexes.has(index)),
  );
  if ((evalCase.expectedFindings?.length ?? 0) > 0 && unmatchedFindingIndexes.size > 0) {
    throw new Error(`produced ${unmatchedFindingIndexes.size} unsupported finding(s)`);
  }
}

function resolveLegacyFindingAssignment(
  evalCase: CodeReviewEvalCase,
  findings: readonly ScoredCodeReviewFinding[],
): ReadonlySet<number> {
  const requiredConcepts = evalCase.requiredFindingTextIncludes ?? [];
  const matched = new Set<number>();
  const matchPath = (path: string): boolean => {
    const existingIndex = findings.findIndex((finding, findingIndex) => {
      return matched.has(findingIndex)
        && finding.location.path === path
        && findingContainsConcepts(finding, requiredConcepts);
    });
    if (existingIndex >= 0) return true;
    const index = findings.findIndex((finding, findingIndex) => {
      return !matched.has(findingIndex)
        && finding.location.path === path
        && findingContainsConcepts(finding, requiredConcepts);
    });
    if (index < 0) return false;
    matched.add(index);
    return true;
  };
  for (const path of evalCase.expectedFindingPaths) {
    if (!matchPath(path)) {
      throw new Error(`missing expected finding concepts on ${path}`);
    }
  }
  if (evalCase.expectedAnyFindingPaths?.length) {
    const path = evalCase.expectedAnyFindingPaths.find(candidate => matchPath(candidate));
    if (!path) throw new Error(`missing finding on one of ${evalCase.expectedAnyFindingPaths.join(", ")}`);
  }
  if (matched.size === 0 && requiredConcepts.length > 0) {
    const index = findings.findIndex(finding => findingContainsConcepts(finding, requiredConcepts));
    if (index < 0) throw new Error(`expected finding text to include ${requiredConcepts.join(", ")}`);
    matched.add(index);
  }
  return matched;
}

function findingContainsConcepts(
  finding: ScoredCodeReviewFinding,
  concepts: readonly string[],
): boolean {
  const text = `${finding.title} ${finding.explanation}`.toLowerCase();
  return concepts.every(concept => text.includes(concept.toLowerCase()));
}

function matchesExpectedFinding(
  finding: ScoredCodeReviewFinding,
  expected: NonNullable<CodeReviewEvalCase["expectedFindings"]>[number],
): boolean {
  if (!finding.location.path || !expected.paths.includes(finding.location.path)) return false;
  if (expected.line !== undefined && finding.location.line !== expected.line) return false;
  if (expected.severities && !expected.severities.includes(finding.severity)) return false;
  const text = `${finding.title} ${finding.explanation}`.toLowerCase();
  return (expected.requiredConcepts ?? []).every(concept => text.includes(concept.toLowerCase()))
    && (expected.requiredConceptAlternatives ?? []).every(alternatives =>
      alternatives.some(concept => text.includes(concept.toLowerCase())));
}

function resolveExpectedFindingAssignment(
  expectedFindings: NonNullable<CodeReviewEvalCase["expectedFindings"]>,
  findings: readonly ScoredCodeReviewFinding[],
): ReadonlySet<number> {
  const findingAssignments = new Map<number, number>();
  const assign = (expectedIndex: number, visited: Set<number>): boolean => {
    for (let findingIndex = 0; findingIndex < findings.length; findingIndex += 1) {
      if (visited.has(findingIndex)
        || !matchesExpectedFinding(findings[findingIndex]!, expectedFindings[expectedIndex]!)) {
        continue;
      }
      visited.add(findingIndex);
      const previousExpected = findingAssignments.get(findingIndex);
      if (previousExpected === undefined || assign(previousExpected, visited)) {
        findingAssignments.set(findingIndex, expectedIndex);
        return true;
      }
    }
    return false;
  };
  for (let expectedIndex = 0; expectedIndex < expectedFindings.length; expectedIndex += 1) {
    if (!assign(expectedIndex, new Set())) {
      const expected = expectedFindings[expectedIndex]!;
      throw new Error(
        `missing expected defect concepts ${describeExpectedConcepts(expected)} on ${expected.paths.join(" or ")}`,
      );
    }
  }
  return new Set(findingAssignments.keys());
}

function describeExpectedConcepts(
  expected: NonNullable<CodeReviewEvalCase["expectedFindings"]>[number],
): string {
  return [
    ...(expected.requiredConcepts ?? []),
    ...(expected.requiredConceptAlternatives ?? []).map(values => `one of (${values.join(" | ")})`),
  ].join(", ");
}
