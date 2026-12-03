import { expect } from "chai";
import {
  computeMemoryContentHash,
  InvalidMemoryContentError,
  normalizeMemoryContent,
  normalizeMemorySearchQuery,
} from "./MemoryPolicy.js";

describe("MemoryPolicy", () => {
  it("normalizes Unicode, line endings, and outer whitespace before hashing", () => {
    const composed = "  Caf\u00e9\r\nPowerShell  ";
    const decomposed = "Cafe\u0301\nPowerShell";

    expect(normalizeMemoryContent(composed)).to.equal("Caf\u00e9\nPowerShell");
    expect(computeMemoryContentHash(composed)).to.equal(computeMemoryContentHash(decomposed));
  });

  it("preserves case and meaningful internal formatting", () => {
    expect(normalizeMemoryContent("  Use PowerShell\n\nNot bash  "))
      .to.equal("Use PowerShell\n\nNot bash");
  });

  it("rejects blank, oversized, and invalid-control content", () => {
    expect(() => normalizeMemoryContent("  ")).to.throw(InvalidMemoryContentError);
    expect(() => normalizeMemoryContent("x".repeat(4_097))).to.throw(InvalidMemoryContentError);
    expect(() => normalizeMemoryContent("unsafe\u0000memory")).to.throw(InvalidMemoryContentError);
  });

  it("normalizes and bounds search queries", () => {
    expect(normalizeMemorySearchQuery("  shell\r\npreference  ")).to.equal("shell\npreference");
    expect(() => normalizeMemorySearchQuery("x".repeat(6), 5)).to.throw(InvalidMemoryContentError);
    expect(() => normalizeMemorySearchQuery("bad\u0001query")).to.throw(InvalidMemoryContentError);
  });
});
