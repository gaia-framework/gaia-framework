import { z } from "zod";
import { githubPullRequestRef } from "../../../../shared/integrations/github/GitHubPullRequestRef.js";
import type { Watcher, WatcherComparison, WatcherDecision, WatcherMatchItem } from "../../domain/Watcher.js";

const decisionSchema = z.object({
  decision: z.enum(["notify", "quiet", "insufficient_evidence"]),
  summary: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]),
  matchedIds: z.array(z.string().min(1).max(255)).max(100).optional(),
}).strict();

const fallbackSummary: Record<WatcherDecision["decision"], string> = {
  notify: "Your watcher found a match.",
  quiet: "This check found no match.",
  insufficient_evidence: "There was not enough information to evaluate this check.",
};

function plainSummary(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > 2000) return undefined;

  // Models sometimes wrap or embed a serialized object or array in an otherwise valid string.
  const hasStructure = /[{}]|```|^\[|\[\s*(?:["[\d-]|true\b|false\b|null\b)/.test(text);
  return hasStructure ? undefined : text;
}

export async function readDecision(
  content: readonly { type: string; text?: string }[],
  rewrite?: (draft: string) => Promise<string | undefined>,
  additions: readonly { id: string }[] = [],
): Promise<WatcherDecision> {
  const output = content.filter(item => item.type === "text").map(item => item.text).join("").trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(output);
  let envelope: unknown;
  try {
    envelope = JSON.parse(fenced?.[1] ?? output);
  } catch {
    // Unstructured model output cannot decide whether to notify.
  }

  const parsed = decisionSchema.safeParse(envelope);
  if (!parsed.success) return { decision: "insufficient_evidence", summary: "The model did not return a valid watcher decision." };

  const { decision, summary, matchedIds } = parsed.data;
  const items = decision === "notify" ? projectMatchedItems(matchedIds, additions) : undefined;
  const projection = items ? { items } : {};
  const plain = plainSummary(summary);
  if (plain) return { decision, summary: plain, ...projection };

  // Formatting cannot change an accepted decision or invalidate its checkpoint.
  const draft = typeof summary === "string" ? summary : JSON.stringify(summary);
  const rewritten = draft.trim() && rewrite ? await rewrite(draft.slice(0, 8192)) : undefined;
  return { decision, summary: plainSummary(rewritten) ?? fallbackSummary[decision], ...projection };
}

function projectMatchedItems(ids: string[] | undefined, additions: readonly { id: string }[]): WatcherMatchItem[] | undefined {
  if (!ids?.length) return undefined;
  const byId = new Map(additions.map(item => [item.id, item]));
  const selected = [...new Set(ids)];
  if (!selected.every(id => byId.has(id))) return undefined;

  return selected.map(id => {
    const raw: Record<string, unknown> = { ...byId.get(id)! };
    const item: WatcherMatchItem = { id };
    if (typeof raw.number === "number" && Number.isSafeInteger(raw.number)) item.number = raw.number;
    if (typeof raw.title === "string") item.title = raw.title.slice(0, 256);
    if (typeof raw.state === "string") item.state = raw.state.slice(0, 64);
    if (typeof raw.htmlUrl === "string" && raw.htmlUrl.length <= 1024) item.htmlUrl = raw.htmlUrl;
    const review = githubPullRequestRef.safeParse(raw.reviewTarget);
    if (review.success && review.data.number === item.number) item.reviewTarget = review.data;
    return item;
  });
}

export function objectValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readToolEvidence(result: unknown): unknown {
  let evidence = result;

  if (typeof result === "string") {
    try {
      evidence = JSON.parse(result);
    } catch {
      evidence = result.trim();
    }
  }

  if (evidence == null || evidence === "" ||
      objectValue(evidence) && (evidence.ok === false || evidence.error != null || evidence.complete === false)) {
    throw new Error("Watcher source returned incomplete or unavailable evidence");
  }

  return evidence;
}

function normalizedUnit(value: string): string {
  const unit = value.trim();
  if (["°f", "fahrenheit"].includes(unit.toLowerCase())) return "fahrenheit";
  if (["°c", "celsius"].includes(unit.toLowerCase())) return "celsius";
  return unit;
}

export function compareObservation(condition: WatcherComparison, evidence: unknown): WatcherDecision {
  let parent: unknown;
  let reading = evidence;

  for (const key of condition.field.split(".")) {
    parent = reading;
    reading = objectValue(parent) && Object.hasOwn(parent, key) ? parent[key] : undefined;
  }

  const unit = objectValue(parent) ? parent.unit : undefined;
  if (condition.unit && (typeof unit !== "string" || normalizedUnit(unit) !== normalizedUnit(condition.unit))) {
    return { decision: "insufficient_evidence", summary: "The observation has a missing or different unit." };
  }

  if (typeof condition.value === "number" && typeof reading === "string" && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(reading.trim())) {
    reading = Number(reading);
  }

  if (typeof reading !== typeof condition.value || typeof reading === "number" && !Number.isFinite(reading)) {
    return { decision: "insufficient_evidence", summary: "The observation does not contain a comparable reading." };
  }

  const matched = condition.operator === "equals" ? reading === condition.value :
    typeof reading === "number" && typeof condition.value === "number" &&
      (condition.operator === "below" ? reading < condition.value : reading > condition.value);

  return {
    decision: matched ? "notify" : "quiet",
    summary: `${condition.field} is ${String(reading)}${condition.unit ? " " + condition.unit : ""}. The requested condition is ${condition.operator} ${String(condition.value)}.`,
  };
}

// For newly present records with explicit stable IDs, send the actual additions to the
// model. Fall back to the full pair when the source has no unambiguous item identity.
export function evaluationEvidence(watcher: Watcher, previous: unknown, current: unknown) {
  if (watcher.matchBehavior === "new_match" && Array.isArray(previous) && Array.isArray(current)) {
    const identified = (item: unknown): item is { id: string } => objectValue(item) && typeof item.id === "string" && item.id.length > 0;
    if (previous.every(identified) && current.every(identified)) {
      const seen = new Set(previous.map(item => item.id));
      const additions = [];

      for (const item of current) {
        if (seen.has(item.id)) continue;

        seen.add(item.id);
        additions.push(item);
      }

      return { previouslyPresent: previous.length, currentlyPresent: current.length, additions };
    }
  }

  return { previous, current };
}
