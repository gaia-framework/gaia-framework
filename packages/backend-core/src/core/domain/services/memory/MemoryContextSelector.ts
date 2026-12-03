import { Memory } from "../../models/memories/Memory.js";
import { MemoryCollectionSummary } from "../../models/memories/MemorySearch.js";

export interface MemoryContextSelectionPolicy {
  readonly fullSetMaxRecords: number;
  readonly fullSetMaxCharacters: number;
  readonly baselineMaxRecords: number;
  readonly baselineMaxCharacters: number;
}

export function resolveMemoryContextLimits(
  summary: MemoryCollectionSummary,
  policy: MemoryContextSelectionPolicy,
): { maxRecords: number; maxCharacters: number; includesFullSet: boolean } {
  const includesFullSet = summary.recordCount <= policy.fullSetMaxRecords
    && summary.contentCharacters <= policy.fullSetMaxCharacters;

  return includesFullSet
    ? {
        maxRecords: policy.fullSetMaxRecords,
        maxCharacters: policy.fullSetMaxCharacters,
        includesFullSet,
      }
    : {
        maxRecords: policy.baselineMaxRecords,
        maxCharacters: policy.baselineMaxCharacters,
        includesFullSet,
      };
}

export function selectMemoryBaseline(
  memories: readonly Memory[],
  maxRecords: number,
  maxCharacters: number,
): readonly Memory[] {
  const selected: Memory[] = [];
  let usedCharacters = 0;

  for (const memory of memories) {
    if (selected.length >= maxRecords) {
      break;
    }

    const contentCharacters = memory.content.length;
    if (usedCharacters + contentCharacters > maxCharacters) {
      continue;
    }

    selected.push(memory);
    usedCharacters += contentCharacters;
  }

  return selected;
}
