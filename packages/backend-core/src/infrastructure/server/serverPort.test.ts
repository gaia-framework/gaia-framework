import { expect } from "chai";
import { resolveServerPort } from "./server.js";

describe("resolveServerPort", () => {
  it("uses the production default only when the port is absent", () => {
    expect(resolveServerPort()).to.equal(3001);
    expect(resolveServerPort(" ")).to.equal(3001);
  });

  it("preserves port zero for ephemeral test listeners", () => {
    expect(resolveServerPort("0")).to.equal(0);
  });

  it("rejects malformed and out-of-range ports", () => {
    expect(() => resolveServerPort("abc")).to.throw(/PORT/);
    expect(() => resolveServerPort("65536")).to.throw(/PORT/);
    expect(() => resolveServerPort("-1")).to.throw(/PORT/);
  });
});
