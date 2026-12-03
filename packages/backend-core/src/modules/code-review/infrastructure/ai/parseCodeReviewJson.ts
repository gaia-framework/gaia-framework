export function parseCodeReviewJson(text: string): unknown {
  const trimmed = text.trim();
  const candidate = unwrapJsonFence(trimmed);
  if (!candidate.startsWith("{") || !candidate.endsWith("}")) {
    throw new Error("Code-review response must contain exactly one JSON object");
  }
  return JSON.parse(candidate);
}

function unwrapJsonFence(value: string): string {
  if (!value.startsWith("```")) return value;
  const firstLineEnd = value.indexOf("\n");
  if (firstLineEnd < 0) return value;
  const language = value.slice(3, firstLineEnd).trim().toLowerCase();
  if (language && language !== "json") return value;
  const closingFence = value.lastIndexOf("```");
  if (closingFence <= firstLineEnd || value.slice(closingFence + 3).trim()) return value;
  return value.slice(firstLineEnd + 1, closingFence).trim();
}
