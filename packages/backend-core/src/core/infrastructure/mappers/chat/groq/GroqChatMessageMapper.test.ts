import { expect } from "chai";
import { GroqChatMessageMapper } from "./GroqChatMessageMapper.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";
import { ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions";

describe("GroqChatMessageMapper", () => {
  const mapper = new GroqChatMessageMapper();

  describe("convertFromMessage", () => {
    it("should convert assistant Message with string content", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: "Hello from assistant",
        conversationId: "conv1"
      } as any;

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("assistant");
      expect(result.content).to.equal("Hello from assistant");
    });

    it("should convert assistant Message with text content array", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [
          { type: "text", text: "Assistant reply" }
        ],
        conversationId: "conv2"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("assistant");
      expect(result.content).to.equal("Assistant reply");
    });

    it("should convert user Message with text and image", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "text", text: "User says hi" },
          { type: "image", url: "base64imgdata" }
        ],
        conversationId: "conv3"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.include({ type: "text", text: "User says hi" });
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
        conversationId: "conv4"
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

    it("should handle empty content array for user", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [],
        conversationId: "conv7"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.equal([{ type: "text", text: "" }]);
    });
  });

  describe("convertToMessage", () => {
    it("should convert ChatCompletionMessageParam with text and image_url to Message", () => {
      const chatMsg: ChatCompletionMessageParam = {
        role: "user",
        content: [
          { type: "text", text: "Hello Groq" },
          {
            type: "image_url",
            image_url: {
              url: "data:image/png;base64,base64imgdata",
              detail: "high"
            }
          }
        ]
      };

      const result = mapper.convertToMessage(chatMsg, "conv5");

      expect(result.role).to.equal("user");
      expect(result.conversationId).to.equal("conv5");
      expect(result.content).to.deep.include({ type: "text", text: "Hello Groq" });
      expect(result.content).to.deep.include({ type: "image", url: "data:image/png;base64,base64imgdata" });
    });

    it("should convert ChatCompletionMessageParam with string content to Message", () => {
      const chatMsg: ChatCompletionMessageParam = {
        role: "assistant",
        content: "Hello from Groq"
      };

      const result = mapper.convertToMessage(chatMsg, "conv6");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv6");
      expect(result.content).to.deep.equal([{ type: "text", text: "Hello from Groq" }]);
    });
  });
});