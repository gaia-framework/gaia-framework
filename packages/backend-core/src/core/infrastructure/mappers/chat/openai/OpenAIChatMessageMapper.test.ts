import { expect } from "chai";
import { OpenAIChatMessageMapper } from "./OpenAIChatMessageMapper.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";
import {
  ChatCompletionAssistantMessageParam,
} from "openai/resources/index.mjs";

describe("OpenAIChatMessageMapper", () => {
  const mapper = new OpenAIChatMessageMapper();

  describe("convertFromMessage", () => {
    it("should convert user Message with text and image to OpenAI ChatCompletionMessageParam", () => {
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
      expect(result.content).to.deep.include({ type: "text", text: "Hello OpenAI" });
      expect(result.content).to.deep.include({
        type: "image_url",
        image_url: {
          url: "data:image/png;base64,base64imgdata",
          detail: "high"
        }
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
        type: "image_url",
        image_url: {
          url: "http://example.com/image.png",
          detail: "high"
        }
      });
    });

    it("preserves arbitrary image data URL MIME types", () => {
      const result = mapper.convertFromMessage({
        role: "user",
        content: [{ type: "image", url: "data:image/webp;base64,AAAA" }],
      });

      expect(result.content).to.deep.include({
        type: "image_url",
        image_url: {
          url: "data:image/webp;base64,AAAA",
          detail: "high",
        },
      });
    });

    it("should convert assistant Message with text content array", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [
          { type: "text", text: "Assistant reply" }
        ],
        conversationId: "conv3"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("assistant");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.include({ type: "text", text: "Assistant reply" });
    });

    it("should preserve assistant text while excluding assistant display images", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [
          { type: "text", text: "Assistant reply" },
          { type: "image", url: "https://example.com/generated.png" },
        ],
        conversationId: "conv-assistant-image",
      };

      const result = mapper.convertFromMessage(message);

      expect(result).to.deep.equal({
        role: "assistant",
        content: [{ type: "text", text: "Assistant reply" }],
      });
    });

    it("should handle empty content array for user", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [],
        conversationId: "conv5"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.equal([{ type: "text", text: "" }]);
    });
  });

  describe("convertToMessage", () => {
    it("should convert an assistant Chat Completions message to Message", () => {
      const chatMsg: ChatCompletionAssistantMessageParam = {
        role: "assistant",
        content: [
          { type: "text", text: "Hello OpenAI" },
        ],
      };

      const result = mapper.convertToMessage(chatMsg, "conv4");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv4");
      expect(result.content).to.deep.include({ type: "text", text: "Hello OpenAI" });
    });
  });
});
