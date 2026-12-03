import { expect } from "chai";
import { normalizeBundledTextResource } from "./BundledTextResource.js";

describe("BundledTextResource", () => {
  it("applies byte limits to platform-normalized text", () => {
    expect(normalizeBundledTextResource("\uFEFFA\r\nB\r\n", "Prompt", 3)).to.equal("A\nB");
    expect(() => normalizeBundledTextResource("ABCD", "Prompt", 3)).to.throw("3-byte limit");
  });
});
