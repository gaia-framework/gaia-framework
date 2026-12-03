import { expect } from "chai";
import { trimSlashes, trimTrailingSlashes } from "./trimSlashes.js";

describe("slash normalization", () => {
  it("preserves URL contents, whitespace, line endings and encoded slashes", () => {
    for (const [input, expected] of [
      ["https://gaia.example.test/api///", "https://gaia.example.test/api"],
      ["/api//v1/", "/api//v1"], ["/encoded%2F/", "/encoded%2F"],
      [" /api/ ", " /api/ "], ["/api/\n", "/api/\n"], ["", ""], ["////", ""],
    ]) expect(trimTrailingSlashes(input)).to.equal(expected);
    expect(trimSlashes("///api//v1///")).to.equal("api//v1");
    expect(trimSlashes("///")).to.equal("");
    expect(trimSlashes("//\n//")).to.equal("\n");
  });

  it("handles long slash runs without changing the path or its non-slash suffix", () => {
    const slashes = "/".repeat(100_000);
    expect(trimTrailingSlashes(`api${slashes}`)).to.equal("api");
    expect(trimTrailingSlashes(`api${slashes}x`)).to.equal(`api${slashes}x`);
    expect(trimSlashes(`${slashes}api${slashes}`)).to.equal("api");
  });
});
