import assert from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { MessageContextService } from "./MessageContextService.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { ModelService } from "../models/ModelService.js";
import { Message } from "../../models/messages/Message.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import ModelServiceImpl from "../models/ModelServiceImpl.js";
import type { ToolInputTokenCounter } from "../../ports/ai/llm/ToolInputTokenCounter.js";
import { LLMContextWindowExceededError } from "../../errors/LLMContextWindowExceededError.js";

describe("MessageContextService", () => {
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let modelServiceMock: sinon.SinonStubbedInstance<ModelService>;
  let toolInputTokenCounter: sinon.SinonStubbedInstance<ToolInputTokenCounter>;
  let service: MessageContextService;

  beforeEach(() => {
    loggerMock = sinon.createStubInstance(WinstonLoggerService);
    modelServiceMock = sinon.createStubInstance(ModelServiceImpl);
    toolInputTokenCounter = {
      countInputTokens: sinon.stub().returns(0),
    } as unknown as sinon.SinonStubbedInstance<ToolInputTokenCounter>;
    service = new MessageContextService(
      loggerMock,
      modelServiceMock,
      toolInputTokenCounter,
    );
  });

  describe("trimToContextLimit", () => {
    it("preserves the auto projection when it fits and budgets longer histories without a message cutoff", async () => {
      const history: Message[] = Array.from({ length: 30 }, (_, i) => ({
        role: "user", content: [{ type: "text", text: "Message number " + i }],
      }));
      const original = structuredClone(history);
      const estimate = () => service.trimToContextLimit("owner", history, "", "custom/model", { preserveProjection: true });
      modelServiceMock.getMaxTokensForModel.resolves(1_000);
      expect(await estimate()).to.equal(history);
      modelServiceMock.getMaxTokensForModel.resolves(300);
      const bounded = await estimate();
      expect(bounded.length).to.be.greaterThan(5).and.lessThan(history.length);
      expect(bounded).to.deep.equal(history.slice(-bounded.length));
      expect(history).to.deep.equal(original);
    });

    it("counts literal tokenizer markers in instructions and older messages as ordinary text", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(1000);
      const history: Message[] = [
        { role: "user", content: [{ type: "text", text: "Explain <|endoftext|>" }] },
        ...Array.from({ length: 8 }, (): Message => ({ role: "user", content: [{ type: "text", text: "Next" }] })),
      ];
      const result = await service.trimToContextLimit(
        "owner", history, "Discuss <|endofprompt|>", "custom/model", { preserveProjection: true },
      );
      expect(result).to.equal(history);
    });

    it("keeps each image editing reference once when the full automatic history fits", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(32_768);
      modelServiceMock.getModels.resolves([{
        id: "custom/model", provider: "custom", providerModel: "model", type: "llm", displayName: "Custom",
        supportsTools: true,
      }]);
      const history: Message[] = [
        { role: "assistant", content: [
          { type: "image", mediaId: "old" }, { type: "text", text: "[GAIA image reference: old]" },
        ] },
        { role: "user", content: [{ type: "image", mediaId: "new" }, { type: "text", text: "Combine both" }] },
      ];
      const result = await service.trimToContextLimit("owner", history, "", "custom/model", {
        preserveProjection: true, tools: [{ name: "edit_image" }],
      });
      expect(result[0]).to.deep.equal(history[0]);
      expect(result[1].content).to.deep.equal([...history[1].content, { type: "text", text: "[GAIA image reference: new]" }]);
      expect(history[1].content).to.have.length(2);
    });

    it("skips the implicit tool catalog on automatic models that cannot call functions", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(3000);
      modelServiceMock.getModelInfo!.resolves({
        id: "custom/text", provider: "custom", providerModel: "text", type: "llm", displayName: "Text",
        supportsTools: false,
      });
      toolInputTokenCounter.countInputTokens.callsFake(tools => tools?.length === 0 ? 0 : 651);
      const history: Message[] = [{ role: "user", content: [{ type: "text", text: " apple".repeat(2400) }] }];
      const result = await service.trimToContextLimit("owner", history, "", "custom/text", { preserveProjection: true });
      expect(result).to.equal(history);
      sinon.assert.calledOnceWithExactly(toolInputTokenCounter.countInputTokens, []);
    });

    it("retains the affordable suffix across numeric token boundaries", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(5);
      const history: Message[] = Array.from({ length: 8 }, (_, sequence) => ({
        role: "user", sequence: sequence + 1, content: [{ type: "text", text: "123" }],
      }));
      const result = await service.trimToContextLimit("owner", history, "", "custom/model");
      expect(result).to.deep.equal(history.slice(-5));

      // The automatic adapter also counts roles, serialized content and framing.
      const automatic = await service.trimToContextLimit("owner", history, "", "custom/model", { preserveProjection: true });
      expect(automatic).to.deep.equal(history.slice(-1));
    });

    it("never drops the latest message to make oversized text fit", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(1);
      await assert.rejects(service.trimToContextLimit("owner", [
        { role: "user", content: [{ type: "text", text: "Old" }] },
        { role: "user", content: [{ type: "text", text: "This text will not fit." }] },
      ], "", "custom/model", { preserveProjection: true }), LLMContextWindowExceededError);
    });

    it("should return the original message history if under the token limit", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(10000);

      const messages: Message[] = [
        {
          role: "user",
          content: [{ type: "text", text: "Hello world" }]
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Hi there!" }]
        }
      ];

      const result = await service.trimToContextLimit(
        "user1",
        [...messages],
        "Instructions here",
        "gpt-4o"
      );

      expect(result).to.deep.equal(messages);
    });

    it("should trim messages from the start if over the token limit", async () => {
      // Set a low max token limit to force trimming
      modelServiceMock.getMaxTokensForModel.resolves(5);

      const messages: Message[] = [
        {
          role: "user",
          content: [{ type: "text", text: "Message one" }]
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Message two" }]
        },
        {
          role: "user",
          content: [{ type: "text", text: "Message three" }]
        }
      ];

      const result = await service.trimToContextLimit(
        "user1",
        [...messages],
        "Instructions here",
        "gpt-4o"
      );

      expect(result.length).to.be.lessThan(messages.length);
    });

    it("reserves tool-schema tokens before retaining conversation history", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(6);
      toolInputTokenCounter.countInputTokens.returns(4);
      const tools = [{ name: "lookup_weather" }];
      const messages: Message[] = [
        { role: "user", content: [{ type: "text", text: "Old message" }] },
        { role: "user", content: [{ type: "text", text: "Now" }] },
      ];

      const result = await service.trimToContextLimit(
        "user1",
        messages,
        "",
        "lmstudio/model",
        { tools, maxOutputTokens: 512 },
      );

      expect(result).to.deep.equal([messages[1]]);
      sinon.assert.calledWith(toolInputTokenCounter.countInputTokens, tools);
      sinon.assert.calledWith(
        modelServiceMock.getMaxTokensForModel,
        "lmstudio/model",
        512,
      );
    });

    it("fails before inference when fixed input and the newest message cannot fit", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(3);
      toolInputTokenCounter.countInputTokens.returns(4);

      await assert.rejects(service.trimToContextLimit(
        "user1",
        [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
        "",
        "lmstudio/model",
      ), LLMContextWindowExceededError);
    });

    it("should handle empty message history gracefully", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(100);

      const result = await service.trimToContextLimit(
        "user1",
        [],
        "Instructions here",
        "gpt-4o"
      );

      expect(result).to.deep.equal([]);
    });

    it("should exclude display-only text content from model context", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(10000);

      const messages: Message[] = [
        {
          role: "user",
          content: [{ type: "text", text: "Hello" }],
        },
        {
          role: "assistant",
          content: [{ type: "reasoning_text", text: "I am thinking through the request." }],
        },
        {
          role: "assistant",
          content: [{ type: "intermediate_text", text: "I am checking tools." }],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
        },
      ];

      const result = await service.trimToContextLimit(
        "user1",
        [...messages],
        "Instructions here",
        "gpt-4o",
      );

      expect(result).to.deep.equal([messages[0], messages[3]]);
    });

    it("should exclude tool invocation content from model context", async () => {
      modelServiceMock.getMaxTokensForModel.resolves(10000);

      const messages: Message[] = [
        {
          role: "assistant",
          content: [
            {
              type: "tool_invocation",
              toolInvocationId: "ti-1",
              toolId: "weather_lookup",
              functionName: "weather_lookup",
              status: "completed",
              displayArguments: { value: { location: "Seattle" } },
              displayResult: { value: { forecast: "rain" } },
            },
            { type: "text", text: "It is raining in Seattle." },
          ],
        },
      ];

      const result = await service.trimToContextLimit(
        "user1",
        [...messages],
        "Instructions here",
        "gpt-4o",
      );

      expect(result).to.deep.equal([
        {
          role: "assistant",
          content: [{ type: "text", text: "It is raining in Seattle." }],
        },
      ]);
    });
  });
});
