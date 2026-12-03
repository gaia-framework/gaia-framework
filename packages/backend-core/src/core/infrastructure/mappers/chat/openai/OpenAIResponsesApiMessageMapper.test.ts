import { expect } from "chai";
import { OpenAIResponsesApiMessageMapper } from "./OpenAIResponsesApiMessageMapper.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";
import { ResponseOutputItem } from "openai/resources/responses/responses.js";

describe("OpenAIResponsesApiMessageMapper", () => {
  const mapper = new OpenAIResponsesApiMessageMapper();

  describe("convertFromMessage", () => {
    it("should convert user Message with text and image to an Easy Input Message", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "text", text: "Hello OpenAI" },
          { type: "image", url: "base64imgdata" }
        ],
        conversationId: "conv1"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.include({ type: "input_text", text: "Hello OpenAI" });
      expect(result.content).to.deep.include({
        type: "input_image",
        detail: "high",
        image_url: "data:image/png;base64,base64imgdata"
      });
    });

    it("should not add base64 prefix for http image URLs", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "image", url: "http://example.com/image.png" }
        ],
        conversationId: "conv2"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.content).to.deep.include({
        type: "input_image",
        detail: "high",
        image_url: "http://example.com/image.png"
      });
    });

    it("should convert assistant history to an Easy Input Message", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [
          { type: "text", text: "Assistant reply" }
        ],
        conversationId: "conv3"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("assistant");
      expect(result.content).to.equal("Assistant reply");
    });

    it("should replay assistant text while excluding assistant display images", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [
          { type: "text", text: "I generated the requested image." },
          { type: "image", url: "https://example.com/generated.png" },
        ],
        conversationId: "conv-assistant-image",
      };

      const result = mapper.convertFromMessage(message);

      expect(result).to.deep.equal({
        role: "assistant",
        type: "message",
        content: "I generated the requested image.",
      });
    });

    it("should omit GAIA-only display content from provider history", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [
          { type: "reasoning_text", text: "A persisted reasoning summary" },
          { type: "intermediate_text", text: "A persisted progress update" },
          {
            type: "tool_invocation",
            toolInvocationId: "tool-invocation-1",
            toolId: "image_generation",
            functionName: "generate_image",
            status: "completed",
          },
          { type: "text", text: "Final answer" },
        ],
        conversationId: "conv-display-content",
      };

      const result = mapper.convertFromMessage(message);

      expect(result.content).to.equal("A persisted reasoning summary\nFinal answer");
    });

    it("should handle empty content array for user", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [],
        conversationId: "conv4"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.equal([{ type: "input_text", text: "" }]);
    });

    it("should handle empty content array for assistant", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [],
        conversationId: "conv5"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("assistant");
      expect(result.content).to.equal("");
    });
  });

  describe("convertToMessage", () => {
    it("should convert ResponseOutputItem with output_text to Message", () => {
      const output: Array<ResponseOutputItem> = [
        {
          type: "message",
          id: "msg-1",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text", text: "OpenAI response", annotations: [],
            }
          ]
        }
      ];

      const result = mapper.convertToMessage(output, "conv6");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv6");
      expect(result.content).to.deep.equal([{ type: "text", text: "OpenAI response" }]);
    });

    it("should convert ResponseOutputItem with reasoning summary to Message", () => {
      const output: Array<ResponseOutputItem> = [
        {
          type: "reasoning",
          id: "msg-1",
          status: "completed",
          summary: [
            { type: "summary_text", text: "Reasoning summary" }
          ]
        }
      ];

      const result = mapper.convertToMessage(output, "conv7");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv7");
      expect(result.content).to.deep.equal([{ type: "reasoning_text", text: "Reasoning summary" }]);
    });

    it("should return default message if output is empty", () => {
      const output: Array<ResponseOutputItem> = [];

      const result = mapper.convertToMessage(output, "conv8");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv8");
      expect(result.content).to.deep.equal([{ type: "text", text: "No response content from OpenAI." }]);
    });

    it("should ignore unknown output item types", () => {
      const output: Array<ResponseOutputItem> = [
        {
          type: "unknown",
          content: [
            { type: "unknown_type", text: "Should be ignored" }
          ]
        } as any
      ];

      const result = mapper.convertToMessage(output, "conv9");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv9");
      expect(result.content).to.deep.equal([{ type: "text", text: "No response content from OpenAI." }]);
    });
  });
});
