const textFields = ["query", "sourceRef", "url", "title", "observedKind", "observedAt"] as const;
const numberFields = ["startLine", "endLine", "totalLines"] as const;

/** Activity shows source identity and navigation, never captured page passages. */
export function projectWebResultDisplay(value: unknown): RunApprovalJsonValue {
  if (!isRecord(value)) return { summary: "Web result details omitted" };

  const result: Record<string, RunApprovalJsonValue> = {};

  for (const field of textFields) {
    if (typeof value[field] === "string") result[field] = value[field].slice(0, field === "url" ? 2048 : 400);
  }

  for (const field of numberFields) {
    if (typeof value[field] === "number") result[field] = value[field];
  }

  if (Array.isArray(value.results)) result.results = value.results.slice(0, 10).map(projectWebResultDisplay);

  if (Array.isArray(value.matches)) {
    result.matchLines = value.matches.slice(0, 20).flatMap(match => isRecord(match) && typeof match.line === "number" ? [match.line] : []);
  }

  if (Array.isArray(value.links)) {
    Object.assign(result, displayLinkSummary(value.links));
  }

  return result;
}

function displayLinkSummary(value: readonly unknown[]): Record<string, RunApprovalJsonValue> {
  const entries = value.slice(0, 100);
  const links = entries.flatMap(link => isRecord(link) && typeof link.id === 'string' && typeof link.url === 'string'
    ? [{ id: link.id, url: link.url }] : []);

  return links.length || !entries.length ? { links }
    : { recordedLinkCount: entries.filter(link => isRecord(link) && typeof link.id === 'string').length };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
import type { RunApprovalJsonValue } from "../../../../../domain/models/runs/RunApproval.js";
