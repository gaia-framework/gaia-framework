import { expect } from "chai";
import { ClaudeChatMessageMapper } from "./ClaudeChatMessageMapper.js";
import Anthropic from "@anthropic-ai/sdk";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";

describe("ClaudeChatMessageMapper", () => {
  const mapper = new ClaudeChatMessageMapper();

  describe("convertFromMessage", () => {
    it("should convert Message with text and image to Anthropic MessageParam", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "text", text: "Hello Claude" },
          { type: "image", url: "base64imgdata" }
        ],
        conversationId: "conv1"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.content)).to.equal(true);
      expect(result.content).to.deep.include({ type: "text", text: "Hello Claude" });
      expect(result.content).to.deep.include({
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: "base64imgdata"
        }
      });
    });

    it("should handle empty content array", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [],
        conversationId: "conv5"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(result.content).to.deep.equal([]);
    });

    it("preserves image MIME data", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [{ type: "image", url: "data:image/webp;base64,UklGRg==" }],
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(result.content).to.deep.equal([{
        type: "image",
        source: { type: "base64", media_type: "image/webp", data: "UklGRg==" },
      }]);
    });

    it("preserves the Assistant role for text history", () => {
      const result = mapper.convertFromMessage({
        role: "assistant",
        content: [{ type: "text", text: "Prior response" }],
      });

      expect(result.role).to.equal("assistant");
    });

    it("accepts canonical Assistant history after switching away from and back to Claude", () => {
      const result = mapper.convertFromMessage({
        role: "assistant",
        content: [{ type: "text", text: "Response produced by another model" }],
      });

      expect(result).to.deep.equal({
        role: "assistant",
        content: [{ type: "text", text: "Response produced by another model" }],
      });
      expect(JSON.stringify(result)).not.to.include("signature");
    });
  });

  describe("convertToMessage", () => {
    it("should convert Anthropic MessageParam with text and image to Message", () => {
      const messageParam: Anthropic.Messages.MessageParam = {
        role: "user",
        content: [
          { type: "text", text: "Hello Claude" },
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/jpeg",
              data: "base64imgdata"
            }
          }
        ]
      };

      const result = mapper.convertToMessage(messageParam, "conv2");

      expect(result.role).to.equal("user");
      expect(result.conversationId).to.equal("conv2");
      expect(result.content).to.deep.include({ type: "text", text: "Hello Claude" });
      expect(result.content).to.deep.include({ type: "image", url: "data:image/jpeg;base64,base64imgdata" });
    });

    it("should handle MessageParam with plain string content", () => {
      const messageParam: Anthropic.Messages.MessageParam = {
        role: "user",
        content: "Just a string"
      };

      const result = mapper.convertToMessage(messageParam, "conv3");

      expect(result.role).to.equal("user");
      expect(result.conversationId).to.equal("conv3");
      expect(result.content).to.deep.equal([{ type: "text", text: "Just a string" }]);
    });

    it("should handle MessageParam with image source type url", () => {
      const messageParam: Anthropic.Messages.MessageParam = {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "url",
              url: "http://example.com/image.jpg"
            }
          }
        ]
      };

      const result = mapper.convertToMessage(messageParam, "conv4");

      expect(result.content).to.deep.equal([
        { type: "image", url: "http://example.com/image.jpg" }
      ]);
    });

    it("rejects unresolved provider file images instead of persisting an undefined URL", () => {
      const messageParam: Anthropic.Messages.MessageParam = {
        role: "user",
        content: [{ type: "image", source: { type: "file", file_id: "file-1" } }],
      };

      expect(() => mapper.convertToMessage(messageParam)).to.throw(
        "Anthropic file images must be resolved before mapping to GAIA messages",
      );
    });

    it("does not persist Anthropic-only thinking signatures or tool blocks", () => {
      const messageParam: Anthropic.Messages.MessageParam = {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "provider reasoning", signature: "opaque-signature" },
          { type: "redacted_thinking", data: "opaque-redacted-data" },
          { type: "tool_use", id: "call-1", name: "lookup", input: {}, caller: { type: "direct" } },
          { type: "text", text: "Canonical answer" },
        ],
      };

      const result = mapper.convertToMessage(messageParam, "conv5");

      expect(result.content).to.deep.equal([{ type: "text", text: "Canonical answer" }]);
      expect(JSON.stringify(result)).not.to.include("opaque-signature");
      expect(JSON.stringify(result)).not.to.include("opaque-redacted-data");
      expect(JSON.stringify(result)).not.to.include("call-1");
    });
  });
});
