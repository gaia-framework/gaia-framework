import type { ContextScope } from "../../../domain/models/projects/ContextScope.js";
import type { CognitiveMemoryStore } from "../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js";
import type { MemoryClaim } from "../../../domain/models/memories/ConsolidatedMemory.js";
import { calendarEvidence } from "../../../domain/models/memories/MemoryCalendar.js";

/** Separate source-supported calendar intervals from the record history available at the end of a UTC day. */
export async function queryHistoricalMemory(
  store: CognitiveMemoryStore,
  userId: string,
  scope: ContextScope,
  asOf: string,
  kind?: MemoryClaim["kind"],
  query?: string,
) {
  // Reuse canonical owner/scope/source revalidation. Never fill a historical miss with recent context.
  const memories = [];
  // These records describe GAIA's knowledge at the close of that UTC day only.
  const onRecord = [];
  const dayEnd = Date.parse(asOf + "T23:59:59.999Z");
  let after: { time: number; id: string } | undefined;
  let truncated = false;
  for (let page = 0; page < 20; page++) {
    const rows = await store.list(
      userId,
      scope,
      kind,
      query,
      true,
      undefined,
      undefined,
      false,
      { limit: 100, after },
    );
    for (const row of rows) {
      if (
        row.state === "uncertain" ||
        row.state === "observed" ||
        (row.kind === "prospective" && row.state === "open")
      )
        continue;
      if (
        (row.kind === "semantic" || row.kind === "user_model") &&
        row.recordedAt != null &&
        row.recordedAt <= dayEnd &&
        (row.supersededAt == null || row.supersededAt > dayEnd)
      )
        onRecord.push({
          id: row.id,
          quote: row.quote,
          recordedAt: row.recordedAt,
          conversationId: row.conversationId,
          messageId: row.messageId,
        });
      const period = calendarEvidence(row.quote, row.observedAt);
      if (period && period.firstDay <= asOf && asOf <= period.lastDay)
        memories.push({
          id: row.id,
          kind: row.kind,
          quote: row.quote,
          period,
          observedAt: row.observedAt,
          recordedAt: row.recordedAt,
          supersededAt: row.supersededAt,
          messageId: row.messageId,
          conversationId: row.conversationId,
        });
    }
    if (rows.length < 100) break;
    const last = rows.at(-1)!;
    after = { time: last.recordedAt!, id: last.id };
    if (page === 19) truncated = true;
  }
  const savedFacts = [];
  if (!kind || kind === "semantic" || kind === "user_model") {
    for (let offset = 0; offset < 2000; offset += 100) {
      const rows = await store.historicalFacts(userId, scope, query, {
        offset,
        limit: 100,
        preferencesOnly: kind === "user_model",
      });
      for (const row of rows) {
        if (
          Date.parse(row.recordedAt) <= dayEnd &&
          (row.endedAt == null || row.endedAt > dayEnd)
        )
          onRecord.push({
            id: row.id,
            quote: row.content,
            recordedAt: row.recordedAt,
          });
        const period = calendarEvidence(
          row.content,
          Date.parse(row.recordedAt),
        );
        if (period && period.firstDay <= asOf && asOf <= period.lastDay)
          savedFacts.push({ ...row, period });
      }
      if (rows.length < 100) break;
      if (offset === 1900) truncated = true;
    }
  }
  return {
    asOf,
    match: memories.length || savedFacts.length ? "dated_evidence" : truncated ? "incomplete" : "unknown",
    onRecord: onRecord.slice(0, 20),
    truncated:
      truncated ||
      memories.length > 20 ||
      savedFacts.length > 20 ||
      onRecord.length > 20,
    memories: memories.slice(0, 20),
    savedFacts: savedFacts.slice(0, 20),
  };
}
