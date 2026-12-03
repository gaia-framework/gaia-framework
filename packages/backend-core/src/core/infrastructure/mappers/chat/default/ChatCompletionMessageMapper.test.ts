import { expect } from "chai";
import { ChatCompletionMessageMapper } from "./ChatCompletionMessageMapper.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";
import { ChatCompletionMessage, ChatCompletionRoles } from "../../../models/chat/index.js";

describe("ChatCompletionMessageMapper", () => {
  const mapper = new ChatCompletionMessageMapper();

  describe("convertFromMessage", () => {
    it("should convert user Message with text and image to ChatCompletionMessage", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "text", text: "Hello Chat" },
          { type: "image", url: "base64imgdata" }
        ],
        conversationId: "conv1"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.include({ type: "text", text: "Hello Chat" });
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

    it("preserves a validated non-PNG image data URL", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [{ type: "image", url: "data:image/webp;base64,UklGRg==" }],
      };

      const result = mapper.convertFromMessage(message);

      expect(result.content).to.deep.include({
        type: "image_url",
        image_url: {
          url: "data:image/webp;base64,UklGRg==",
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

    it("should handle empty content array for user", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [],
        conversationId: "conv4"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.equal([{ type: "text", text: "" }]);
    });
  });

  describe("convertToMessage", () => {
    it("should convert ChatCompletionMessage with text and image_url to Message", () => {
      const chatMsg: ChatCompletionMessage = {
        role: ChatCompletionRoles.User,
        content: [
          { type: "text", text: "Hello Chat" },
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
      expect(result.content).to.deep.include({ type: "text", text: "Hello Chat" });
      expect(result.content).to.deep.include({ type: "image", url: "data:image/png;base64,base64imgdata" });
    });

    it("should convert ChatCompletionMessage with string content to Message", () => {
      const chatMsg: ChatCompletionMessage = {
        role: ChatCompletionRoles.Assistant,
        content: "Hello from Chat"
      };

      const result = mapper.convertToMessage(chatMsg, "conv6");

      expect(result.role).to.equal(ChatCompletionRoles.Assistant);
      expect(result.conversationId).to.equal("conv6");
      expect(result.content).to.deep.equal([{ type: "text", text: "Hello from Chat" }]);
    });

    it("should handle empty content array for assistant", () => {
      const chatMsg: ChatCompletionMessage = {
        role: ChatCompletionRoles.Assistant,
        content: []
      };

      const result = mapper.convertToMessage(chatMsg, "conv7");

      expect(result.role).to.equal(ChatCompletionRoles.Assistant);
      expect(result.conversationId).to.equal("conv7");
      expect(result.content).to.deep.equal([]);
    });
  });
});
