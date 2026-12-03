import { expect } from "chai";
import { GeminiChatMessageMapper } from "./GeminiChatMessageMapper.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";
import { Content } from "@google/genai";

describe("GeminiChatMessageMapper", () => {
  const mapper = new GeminiChatMessageMapper();

  describe("convertFromMessage", () => {
    it("should convert Message with text and image to Gemini Content", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "text", text: "Hello Gemini" },
          { type: "image", url: "base64imgdata" }
        ],
        conversationId: "conv1"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(Array.isArray(result.parts)).to.equal(true);
      expect(result.parts).to.deep.include({
        text: "Hello Gemini"
      });
      expect(result.parts).to.deep.include({
        inlineData: {
          mimeType: "image/png",
          data: "base64imgdata"
        }
      });
    });
    
    it("should handle empty parts array", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [],
        conversationId: "conv5"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.role).to.equal("user");
      expect(result.parts).to.deep.equal([]);
    });

    it("splits a validated image data URL into MIME and base64 fields", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [{ type: "image", url: "data:image/webp;base64,UklGRg==" }],
      };

      const result = mapper.convertFromMessage(message);

      expect(result.parts).to.deep.include({
        inlineData: { mimeType: "image/webp", data: "UklGRg==" },
      });
    });

    it("adds the replay bypass signature only to reconstructed model content", () => {
      const result = mapper.convertFromMessage({
        role: "assistant",
        content: [
          { type: "text", text: "Earlier Gemini output" },
          { type: "image", url: "data:image/png;base64,aGVsbG8=" },
        ],
      });

      expect(result.role).to.equal("model");
      expect(result.parts).to.deep.equal([
        {
          text: "Earlier Gemini output",
          thoughtSignature: "skip_thought_signature_validator",
        },
        {
          inlineData: { mimeType: "image/png", data: "aGVsbG8=" },
          thoughtSignature: "skip_thought_signature_validator",
        },
      ]);
    });
  });

  describe("convertToMessage", () => {
    it("should convert Gemini Content with text and image to Message", () => {
      const content: Content = {
        role: "user",
        parts: [
          { text: "Hello Gemini" },
          {
            inlineData: {
              mimeType: "image/jpeg",
              data: "base64imgdata"
            }
          }
        ]
      };

      const result = mapper.convertToMessage(content, "conv2");

      expect(result.role).to.equal("user");
      expect(result.conversationId).to.equal("conv2");
      expect(result.content).to.deep.include({ type: "text", text: "Hello Gemini" });
      expect(result.content).to.deep.include({ type: "image", url: "data:image/jpeg;base64,base64imgdata" });
    });

    it("should handle Content with only text", () => {
      const content: Content = {
        role: "user",
        parts: [
          { text: "Just text" }
        ]
      };

      const result = mapper.convertToMessage(content, "conv3");

      expect(result.role).to.equal("user");
      expect(result.conversationId).to.equal("conv3");
      expect(result.content).to.deep.equal([{ type: "text", text: "Just text" }]);
    });

    it("should handle Content with only image", () => {
      const content: Content = {
        role: "user",
        parts: [
          {
            inlineData: {
              mimeType: "image/jpeg",
              data: "base64imgdata"
            }
          }
        ]
      };

      const result = mapper.convertToMessage(content, "conv4");

      expect(result.role).to.equal("user");
      expect(result.conversationId).to.equal("conv4");
      expect(result.content).to.deep.equal([{ type: "image", url: "data:image/jpeg;base64,base64imgdata" }]);
    });

    it("should map model role to assistant", () => {
      const content: Content = {
        role: "model",
        parts: [
          { text: "Assistant reply" }
        ]
      };

      const result = mapper.convertToMessage(content, "conv6");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv6");
      expect(result.content).to.deep.equal([{ type: "text", text: "Assistant reply" }]);
    });
  });
});
