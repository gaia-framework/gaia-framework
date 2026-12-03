import { expect } from "chai";
import sinon from "sinon";

import { SpecTool } from "./SpecTool.js";
import type { ToolFunctionSpec, ToolSpec } from "./ToolSpec.js";
import type { FunctionHandlerMapping } from "./BaseTool.js";
import type { FunctionToolSchema } from "../../../../domain/models/tools/schemas/FunctionToolSchema.js";

describe("SpecTool", () => {
  afterEach(() => {
    sinon.restore();
  });

  describe("constructor", () => {
    it("sets id and description from the spec", () => {
      const spec: ToolSpec = {
        id: "myTool",
        description: "My tool description",
        functions: [],
      };

      const tool = new SpecTool(spec);

      expect(tool.id).to.equal("myTool");
      expect(tool.description).to.equal("My tool description");
    });
  });

  describe("getFunctionMappings()", () => {
    it("returns a mapping keyed by function name", () => {
      const functions: ToolFunctionSpec[] = [
        {
          schema: {
            name: "ping",
            description: "Ping",
            parameters: { type: "object", properties: {} },
          },
          handler: async () => "pong",
        },
        {
          schema: {
            name: "echo",
            description: "Echo",
            parameters: { type: "object", properties: {} },
          },
          handler: async () => "ok",
        },
      ];

      const spec: ToolSpec = { id: "t", description: "d", functions };

      const tool = new SpecTool(spec);
      const mappings: FunctionHandlerMapping = tool.getFunctionMappings();

      expect(mappings).to.be.an("object");
      expect(Object.keys(mappings)).to.have.members(["ping", "echo"]);
      expect(mappings["ping"]).to.be.a("function");
      expect(mappings["echo"]).to.be.a("function");
    });

    it("invokes the underlying handler with (args, userId, conversationId) and returns its result", async () => {
      const handler1 = sinon.stub().resolves({ ok: true });
      const handler2 = sinon.stub().resolves("done");

      const functions: ToolFunctionSpec[] = [
        {
          schema: {
            name: "fn1",
            description: "Fn1",
            parameters: { type: "object", properties: {} },
          },
          handler: handler1,
        },
        {
          schema: {
            name: "fn2",
            description: "Fn2",
            parameters: { type: "object", properties: {} },
          },
          handler: handler2,
        },
      ];

      const spec: ToolSpec = { id: "t", description: "d", functions };

      const tool = new SpecTool(spec);
      const mappings = tool.getFunctionMappings();

      const res1 = await mappings["fn1"]({ a: 1 }, "user-1", "conv-1");
      expect(res1).to.deep.equal({ ok: true });
      expect(handler1.calledOnce).to.equal(true);
      expect(handler1.firstCall.args).to.deep.equal([{ a: 1 }, "user-1", "conv-1"]);

      const res2 = await mappings["fn2"]({ b: 2 }, "user-2");
      expect(res2).to.equal("done");
      expect(handler2.calledOnce).to.equal(true);
      expect(handler2.firstCall.args).to.deep.equal([{ b: 2 }, "user-2", undefined]);
    });

    it("if duplicate function names exist, later entries overwrite earlier ones", async () => {
      const first = sinon.stub().resolves("first");
      const second = sinon.stub().resolves("second");

      const functions: ToolFunctionSpec[] = [
        {
          schema: {
            name: "dup",
            description: "First",
            parameters: { type: "object", properties: {} },
          },
          handler: first,
        },
        {
          schema: {
            name: "dup",
            description: "Second",
            parameters: { type: "object", properties: {} },
          },
          handler: second,
        },
      ];

      const spec: ToolSpec = { id: "t", description: "d", functions };

      const tool = new SpecTool(spec);
      const mappings = tool.getFunctionMappings();

      const result = await mappings["dup"]({}, "u");
      expect(result).to.equal("second");
      expect(first.called).to.equal(false);
      expect(second.calledOnce).to.equal(true);
    });
  });

  describe("getSchemas()", () => {
    it("returns FunctionToolSchema entries derived from the spec functions", () => {
      const functions: ToolFunctionSpec[] = [
        {
          schema: {
            name: "search",
            description: "Search things",
            parameters: {
              type: "object",
              properties: {
                q: { type: "string", description: "query" },
              },
              required: ["q"],
            },
          },
          handler: async () => ({ ok: true }),
        },
        {
          schema: {
            name: "get",
            description: "Get one",
            parameters: { type: "object", properties: { id: { type: "string" } } },
          },
          handler: async () => ({ ok: true }),
        },
      ];

      const spec: ToolSpec = { id: "t", description: "d", functions };

      const tool = new SpecTool(spec);
      const schemas = tool.getSchemas();

      const expected: FunctionToolSchema[] = [
        {
          name: "search",
          description: "Search things",
          parameters: {
            type: "object",
            properties: {
              q: { type: "string", description: "query" },
            },
            required: ["q"],
          },
        },
        {
          name: "get",
          description: "Get one",
          parameters: { type: "object", properties: { id: { type: "string" } } },
        },
      ];

      expect(schemas).to.deep.equal(expected);
    });
  });

  describe("function metadata", () => {
    it("derives approval and argument display policy from function specs", () => {
      const spec: ToolSpec = {
        id: "t",
        description: "d",
        functions: [
          {
            schema: {
              name: "dangerous",
              description: "Dangerous",
              parameters: { type: "object", properties: {} },
            },
            approval: {
              mode: "always",
              approvalCategory: "demo",
              summary: "Approve dangerous action",
            },
            argumentDisplay: {
              fields: {
                accessToken: { visibility: "secret" },
              },
            },
            handler: async () => ({ ok: true }),
          },
        ],
      };

      const tool = new SpecTool(spec);

      expect(tool.getApprovalPolicy()).to.deep.equal({
        dangerous: {
          mode: "always",
          approvalCategory: "demo",
          summary: "Approve dangerous action",
        },
      });
      expect(tool.getArgumentDisplayPolicy()).to.deep.equal({
        dangerous: {
          fields: {
            accessToken: { visibility: "secret" },
          },
        },
      });
    });
  });

  describe("handle()", () => {
    it("routes calls to the appropriate function mapping", async () => {
      const handler = sinon.stub().resolves({ ok: true });

      const spec: ToolSpec = {
        id: "t",
        description: "d",
        functions: [
          {
            schema: {
              name: "run",
              description: "Run",
              parameters: { type: "object", properties: {} },
            },
            handler,
          },
        ],
      };

      const tool = new SpecTool(spec);
      const res = await tool.handle("run", { x: 1 }, "user-1", "conv-1");

      expect(res).to.deep.equal({ ok: true });
      expect(handler.calledOnce).to.equal(true);
      expect(handler.firstCall.args).to.deep.equal([{ x: 1 }, "user-1", "conv-1"]);
    });

    it("throws when the function name is not supported", async () => {
      const spec: ToolSpec = { id: "t", description: "d", functions: [] };
      const tool = new SpecTool(spec);

      try {
        await tool.handle("missing", {}, "user-1");
        expect.fail("Expected tool.handle to throw");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Keep this assertion resilient to BaseTool error message changes, but still meaningful.
        expect(msg.toLowerCase()).to.include("missing");
      }
    });
  });

  describe("getEnabledOverride()", () => {
    it("returns spec.isEnabled() when it is a function", () => {
      const spec: ToolSpec = {
        id: "t",
        description: "d",
        isEnabled: () => false,
        functions: [],
      };

      const tool = new SpecTool(spec);
      expect(tool.getEnabledOverride()).to.equal(false);
    });

    it("returns spec.isEnabled when it is a boolean", () => {
      const spec: ToolSpec = {
        id: "t",
        description: "d",
        isEnabled: true,
        functions: [],
      };

      const tool = new SpecTool(spec);
      expect(tool.getEnabledOverride()).to.equal(true);
    });

    it("returns undefined when spec.isEnabled is not provided", () => {
      const spec: ToolSpec = { id: "t", description: "d", functions: [] };
      const tool = new SpecTool(spec);

      expect(tool.getEnabledOverride()).to.be.undefined;
    });
  });
});