export const DEFAULT_CODE_REVIEW_GENERATED_PATH_PATTERNS = Object.freeze([
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/node_modules/**",
  "**/*.min.js",
  "**/*.map",
  "**/package-lock.json",
  "**/yarn.lock",
]);

export function classifyCodeReviewPath(
  path: string,
  generatedPathPatterns: readonly string[],
): string | undefined {
  return generatedPathPatterns.some(pattern => matchesSimpleGlob(path, pattern))
    ? "generated_or_vendor"
    : undefined;
}

export function isCompleteCodeReviewPatch(
  patch: string | undefined,
  expectedAdditions: number,
  expectedDeletions: number,
): boolean {
  if (!patch) return false;
  let additions = 0;
  let deletions = 0;
  let hunkCount = 0;
  let hunk: { oldRemaining: number; newRemaining: number } | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      if (hunk && (hunk.oldRemaining !== 0 || hunk.newRemaining !== 0)) return false;
      hunk = parseHunkLengths(line);
      if (!hunk) return false;
      hunkCount += 1;
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith(String.raw`\ No newline at end of file`)) continue;
    if (hunk.oldRemaining === 0 && hunk.newRemaining === 0) {
      if (line === "") continue;
      return false;
    }
    if (line.startsWith(" ")) {
      hunk.oldRemaining -= 1;
      hunk.newRemaining -= 1;
    } else if (line.startsWith("+")) {
      additions += 1;
      hunk.newRemaining -= 1;
    } else if (line.startsWith("-")) {
      deletions += 1;
      hunk.oldRemaining -= 1;
    } else {
      return false;
    }
    if (hunk.oldRemaining < 0 || hunk.newRemaining < 0) return false;
  }
  return hunkCount > 0
    && hunk?.oldRemaining === 0
    && hunk.newRemaining === 0
    && additions === expectedAdditions
    && deletions === expectedDeletions;
}

function parseHunkLengths(header: string): { oldRemaining: number; newRemaining: number } | undefined {
  const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: |$)/.exec(header);
  if (!match) return undefined;
  return {
    oldRemaining: match[1] === undefined ? 1 : Number(match[1]),
    newRemaining: match[2] === undefined ? 1 : Number(match[2]),
  };
}

export function matchesSimpleGlob(path: string, pattern: string): boolean {
  const segments = pattern.replaceAll("\\", "/").split("/");
  let expression = "";
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const last = index === segments.length - 1;
    if (segment === "**") {
      expression += last ? ".*" : "(?:[^/]+/)*";
      continue;
    }
    expression += escapeRegexLiteral(segment).replaceAll("*", "[^/]*");
    if (!last) expression += "/";
  }
  return new RegExp(`^${expression}$`).test(path);
}

function escapeRegexLiteral(value: string): string {
  const specialCharacters = String.raw`.+^$(){}|[]\?`;
  return [...value].map(character => specialCharacters.includes(character) ? `\\${character}` : character).join("");
}
