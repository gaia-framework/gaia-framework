import { expect } from "chai";
import sinon from "sinon";
import { ToolProcessor } from "./ToolProcessor.js";
import { ToolRegistry } from "../registry/ToolRegistry.js";
import { FunctionToolSchema } from "../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { ToolReference } from "../../../../domain/models/tools/ToolReference.js";

describe("ToolProcessor", () => {
  let toolRegistryStub: sinon.SinonStubbedInstance<ToolRegistry>;
  let processor: ToolProcessor;

  const schemaA: FunctionToolSchema = {
    name: "get_weather",
    description: "Get weather info",
    parameters: {
      type: "object",
      properties: {
        location: { type: "string", description: "Location name" }
      },
      required: ["location"]
    }
  };

  const schemaB: FunctionToolSchema = {
    name: "get_news",
    description: "Get news info",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", description: "News topic" }
      },
      required: ["topic"]
    }
  };

  beforeEach(() => {
    toolRegistryStub = sinon.createStubInstance(ToolRegistry);
    processor = new ToolProcessor(toolRegistryStub);
  });

  it("should convert schemas to LLMTool format with toTools (all tools)", () => {
    toolRegistryStub.getAllSchemas.returns([schemaA, schemaB]);
    const result = processor.toTools();
    expect(result).to.have.lengthOf(2);
    expect(result[0]).to.deep.equal({ type: "function", function: schemaA });
    expect(result[1]).to.deep.equal({ type: "function", function: schemaB });
  });

  it("should convert schemas to LLMTool format with toTools (specific tools)", () => {
    toolRegistryStub.getSchemasForReferences.returns([schemaA]);
    const tools: ToolReference[] = [{ name: "get_weather" }];
    const result = processor.toTools(tools);
    expect(result).to.have.lengthOf(1);
    expect(result[0]).to.deep.equal({ type: "function", function: schemaA });
  });

  it("should get schemas for all tools if no argument is passed", () => {
    toolRegistryStub.getAllSchemas.returns([schemaA, schemaB]);
    const result = processor.getSchemasForTools();
    expect(result).to.have.lengthOf(2);
    expect(result[0]).to.equal(schemaA);
    expect(result[1]).to.equal(schemaB);
  });

  it("should get schemas for specific tools if argument is passed", () => {
    toolRegistryStub.getSchemasForReferences.returns([schemaB]);
    const tools: ToolReference[] = [{ name: "get_news" }];
    const result = processor.getSchemasForTools(tools);
    expect(result).to.have.lengthOf(1);
    expect(result[0]).to.equal(schemaB);
  });

  it("normalizes empty and missing parameter schemas for model providers", () => {
    const emptySchema: FunctionToolSchema = {
      name: "list_items",
      description: "List items",
      parameters: {},
    };
    const missingSchema: FunctionToolSchema = {
      name: "get_status",
      description: "Get status",
    };
    toolRegistryStub.getAllSchemas.returns([emptySchema, missingSchema]);

    const result = processor.getSchemasForTools();

    expect(result.map(schema => schema.parameters)).to.deep.equal([
      { type: "object", properties: {} },
      { type: "object", properties: {} },
    ]);
    expect(emptySchema.parameters).to.deep.equal({});
    expect(missingSchema.parameters).to.be.undefined;
  });

  it("preserves already-valid parameter schemas by reference", () => {
    toolRegistryStub.getAllSchemas.returns([schemaA]);

    const [result] = processor.getSchemasForTools();

    expect(result).to.equal(schemaA);
    expect(result.parameters).to.equal(schemaA.parameters);
  });
});
