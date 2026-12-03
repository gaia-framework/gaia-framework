import { expect } from "chai";
import sinon from "sinon";
import { OpenRouterService } from "./OpenRouterService.js";
import { ConfigService } from "@gaia-framework/config";

describe("OpenRouter optional credentials", () => {
  it("can construct and enumerate the disabled provider without an API key", () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getString.returns("");
    const provider = new OpenRouterService(config);
    expect(provider.getModels().length).to.be.greaterThan(0);
    sinon.assert.notCalled(config.getString);
  });
});
