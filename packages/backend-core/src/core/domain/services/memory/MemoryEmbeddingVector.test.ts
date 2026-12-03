import { expect } from "chai";
import { combineMemoryEmbeddingChunks } from "./MemoryEmbeddingVector.js";

describe("MemoryEmbeddingVector", () => {
  it("normalizes one vector and the centroid of multiple chunks", () => {
    expect(combineMemoryEmbeddingChunks([
      { text: "one", embedding: [3, 4], chunkIndex: 0, model: "model" },
    ])).to.deep.equal([0.6, 0.8]);

    const centroid = combineMemoryEmbeddingChunks([
      { text: "one", embedding: [1, 0], chunkIndex: 0, model: "model" },
      { text: "two", embedding: [0, 1], chunkIndex: 1, model: "model" },
    ]);
    expect(centroid[0]).to.be.closeTo(Math.SQRT1_2, 1e-12);
    expect(centroid[1]).to.be.closeTo(Math.SQRT1_2, 1e-12);
  });

  it("rejects empty, inconsistent, non-finite, and zero vectors", () => {
    expect(() => combineMemoryEmbeddingChunks([])).to.throw("no vectors");
    expect(() => combineMemoryEmbeddingChunks([
      { text: "one", embedding: [1], chunkIndex: 0, model: "model" },
      { text: "two", embedding: [1, 2], chunkIndex: 1, model: "model" },
    ])).to.throw("inconsistent dimensions");
    expect(() => combineMemoryEmbeddingChunks([
      { text: "one", embedding: [Number.NaN], chunkIndex: 0, model: "model" },
    ])).to.throw("non-finite");
    expect(() => combineMemoryEmbeddingChunks([
      { text: "one", embedding: [0, 0], chunkIndex: 0, model: "model" },
    ])).to.throw("zero-magnitude");
  });
});
