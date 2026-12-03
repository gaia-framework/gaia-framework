import { expect } from "chai";
import { Memory } from "../../models/memories/Memory.js";
import { mergeMemorySearchCandidates } from "./MemorySearchRanking.js";

function memory(id: string, updatedAt: string): Memory {
  return { id, userId: "user", content: id, updatedAt: new Date(updatedAt) };
}

describe("MemorySearchRanking", () => {
  it("uses reciprocal-rank fusion and deduplicates memories", () => {
    const lexicalOnly = memory("lexical", "2026-01-03T00:00:00Z");
    const shared = memory("shared", "2026-01-01T00:00:00Z");
    const semanticOnly = memory("semantic", "2026-01-02T00:00:00Z");

    const result = mergeMemorySearchCandidates(
      [{ memory: lexicalOnly, score: 10 }, { memory: shared, score: 9 }],
      [{ memory: semanticOnly, score: 1 }, { memory: shared, score: 0.9 }],
      3,
    );

    expect(result.map(candidate => candidate.id)).to.deep.equal(["shared", "lexical", "semantic"]);
  });

  it("breaks equal fused ranks by recency and then stable id", () => {
    const older = memory("b", "2026-01-01T00:00:00Z");
    const newerA = memory("a", "2026-01-02T00:00:00Z");
    const newerC = memory("c", "2026-01-02T00:00:00Z");

    expect(mergeMemorySearchCandidates(
      [{ memory: older, score: 3 }],
      [{ memory: newerC, score: 2 }],
      2,
    ).map(candidate => candidate.id)).to.deep.equal(["c", "b"]);

    expect(mergeMemorySearchCandidates(
      [{ memory: newerC, score: 1 }],
      [{ memory: newerA, score: 1 }],
      2,
    ).map(candidate => candidate.id)).to.deep.equal(["a", "c"]);
  });
});
