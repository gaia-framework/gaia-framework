import { expect } from "chai";
import { Memory } from "../../models/memories/Memory.js";
import { resolveMemoryContextLimits, selectMemoryBaseline } from "./MemoryContextSelector.js";

describe("MemoryContextSelector", () => {
  const policy = {
    fullSetMaxRecords: 20,
    fullSetMaxCharacters: 8_192,
    baselineMaxRecords: 8,
    baselineMaxCharacters: 4_096,
  };

  it("selects the full collection only when both full-set limits fit", () => {
    expect(resolveMemoryContextLimits({ recordCount: 20, contentCharacters: 8_192 }, policy))
      .to.deep.equal({ maxRecords: 20, maxCharacters: 8_192, includesFullSet: true });
    expect(resolveMemoryContextLimits({ recordCount: 21, contentCharacters: 100 }, policy))
      .to.deep.equal({ maxRecords: 8, maxCharacters: 4_096, includesFullSet: false });
    expect(resolveMemoryContextLimits({ recordCount: 2, contentCharacters: 8_193 }, policy))
      .to.deep.equal({ maxRecords: 8, maxCharacters: 4_096, includesFullSet: false });
  });

  it("keeps newest input order while enforcing record and character budgets", () => {
    const memories: Memory[] = [
      { id: "new", userId: "user", content: "1234" },
      { id: "too-large", userId: "user", content: "123456" },
      { id: "older", userId: "user", content: "12" },
    ];

    expect(selectMemoryBaseline(memories, 2, 6).map(memory => memory.id))
      .to.deep.equal(["new", "older"]);
    expect(memories.map(memory => memory.id)).to.deep.equal(["new", "too-large", "older"]);
  });
});
