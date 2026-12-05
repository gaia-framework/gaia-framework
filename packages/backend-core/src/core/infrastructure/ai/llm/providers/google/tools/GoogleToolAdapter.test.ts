import { expect } from "chai";
import { buildGoogleFunctionTools } from "./GoogleToolAdapter.js";

describe("GoogleToolAdapter", () => {
  it("builds exact function declarations without enabling Google built-ins", () => {
    const tools = buildGoogleFunctionTools({
      getSchemasForTools: () => [{
        name: "lookup_weather",
        description: "Look up weather",
        parameters: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      }],
    } as never, [{ name: "lookup_weather" }]);

    expect(tools).to.deep.equal([{
      functionDeclarations: [{
        name: "lookup_weather",
        description: "Look up weather",
        parametersJsonSchema: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      }],
    }]);
    expect(tools?.[0]).not.to.have.property("googleSearch");
    expect(tools?.[0]).not.to.have.property("urlContext");
    expect(tools?.[0]).not.to.have.property("googleMaps");
  });
});
