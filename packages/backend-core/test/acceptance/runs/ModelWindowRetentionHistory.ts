import assert from 'node:assert/strict';
import { archivedToolReportHistory } from './AutonomousContextProfiles.ts';
import { RETENTION_FACTS, retentionHistory, type RetentionHistoryEntry } from './ContextRetentionScenario.ts';

export interface ModelWindowFactPlacement {
  checkpoint: number;
  position: 'early' | 'middle' | 'late';
  prefixItems: number;
}

/** Reuse each complete original fact/correction/tool-result bundle at a different history depth. */
export function modelWindowRetentionHistory(pageCount: number): {
  entries: RetentionHistoryEntry[];
  placements: ModelWindowFactPlacement[];
} {
  assert(pageCount >= 2, 'At least two archive pages must separate the three fact bundles');
  const original = retentionHistory(0);
  const starts = RETENTION_FACTS.map(fact => original.findIndex(entry =>
    entry.role === 'user' && entry.text.startsWith(`Checkpoint ${fact.checkpoint}:`)));
  const notesStart = original.findIndex(entry => entry.toolCallId === 'historical_vendor_notes');
  assert(starts.every(start => start >= 1) && notesStart > starts[2], 'The shared retention history must contain three complete fact bundles');
  const archive = archivedToolReportHistory(pageCount).map(page => ({ role: page.role, text: page.content }));
  const entries = original.slice(0, starts[0]);
  const placements: ModelWindowFactPlacement[] = [];
  const positions = ['early', 'middle', 'late'] as const;
  for (let index = 0; index < starts.length; index++) {
    const archiveStart = Math.floor(Math.max(0, index - 1) * pageCount / 2);
    const archiveEnd = Math.floor(index * pageCount / 2);
    entries.push(...archive.slice(archiveStart, archiveEnd));
    entries.push(...original.slice(starts[index], starts[index + 1] ?? notesStart));
    placements.push({ checkpoint: RETENTION_FACTS[index].checkpoint, position: positions[index], prefixItems: entries.length });
  }
  entries.push(...original.slice(notesStart));
  return { entries, placements };
}
