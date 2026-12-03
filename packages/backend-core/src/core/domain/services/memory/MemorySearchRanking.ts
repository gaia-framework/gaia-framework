import { Memory } from "../../models/memories/Memory.js";
import { RankedMemoryCandidate } from "../../models/memories/MemorySearch.js";

const RECIPROCAL_RANK_FUSION_K = 60;

export function mergeMemorySearchCandidates(
  lexical: readonly RankedMemoryCandidate[],
  semantic: readonly RankedMemoryCandidate[],
  limit: number,
): readonly Memory[] {
  const candidates = new Map<string, { memory: Memory; fusedScore: number }>();

  addCandidateRanks(candidates, lexical);
  addCandidateRanks(candidates, semantic);

  return [...candidates.values()]
    .sort(compareFusedCandidates)
    .slice(0, limit)
    .map(candidate => candidate.memory);
}

function addCandidateRanks(
  candidates: Map<string, { memory: Memory; fusedScore: number }>,
  ranked: readonly RankedMemoryCandidate[],
): void {
  ranked.forEach((candidate, index) => {
    const existing = candidates.get(candidate.memory.id);
    const contribution = 1 / (RECIPROCAL_RANK_FUSION_K + index + 1);
    candidates.set(candidate.memory.id, {
      memory: candidate.memory,
      fusedScore: (existing?.fusedScore ?? 0) + contribution,
    });
  });
}

function compareFusedCandidates(
  left: { memory: Memory; fusedScore: number },
  right: { memory: Memory; fusedScore: number },
): number {
  const scoreDifference = right.fusedScore - left.fusedScore;
  if (scoreDifference !== 0) {
    return scoreDifference;
  }

  const updatedDifference = timestamp(right.memory.updatedAt) - timestamp(left.memory.updatedAt);
  if (updatedDifference !== 0) {
    return updatedDifference;
  }

  const createdDifference = timestamp(right.memory.createdAt) - timestamp(left.memory.createdAt);
  return createdDifference !== 0
    ? createdDifference
    : left.memory.id.localeCompare(right.memory.id);
}

function timestamp(value?: unknown): number {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}
