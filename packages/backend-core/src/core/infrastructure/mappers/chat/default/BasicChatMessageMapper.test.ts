import { expect } from "chai";
import { BasicChatMessageMapper } from "./BasicChatMessageMapper.js";
import { BasicChatMessage, BasicRoles } from "../../../models/chat/messages/BasicChatMessage.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";

describe("BasicChatMessageMapper", () => {
  const mapper = new BasicChatMessageMapper();

  describe("convertFromMessage", () => {
    it("should convert Message with text content to BasicChatMessage", () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [{ type: "text", text: "Hello world" }],
        conversationId: "conv1"
      };

      const result = mapper.convertFromMessage(message);

      expect(result).to.be.instanceOf(BasicChatMessage);
      expect(result.content).to.equal("Hello world");
      expect(result.role).to.equal(BasicRoles.User);
    });

    it("should convert Message with no text content to BasicChatMessage with empty string", () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [{ type: "image", url: "img.png" }],
        conversationId: "conv2"
      };

      const result = mapper.convertFromMessage(message);

      expect(result).to.be.instanceOf(BasicChatMessage);
      expect(result.content).to.equal("");
      expect(result.role).to.equal(BasicRoles.Assistant);
    });

    it("should convert Message with multiple content items and pick first text", () => {
      const message: Message<LLMInputContentItem> = {
        role: "system",
        content: [
          { type: "image", url: "img.png" },
          { type: "text", text: "First text" },
          { type: "text", text: "Second text" }
        ],
        conversationId: "conv3"
      };

      const result = mapper.convertFromMessage(message);

      expect(result.content).to.equal("First text");
      expect(result.role).to.equal(BasicRoles.System);
    });

    it("keeps the whole visible turn for providers that accept a single text string", () => {
      for (const role of ['user', 'assistant'] as const) {
        const result = mapper.convertFromMessage({ role, content: [
          { type: 'text', text: 'Earlier context' }, { type: 'text', text: 'Red, blue' },
        ] });

        expect(result.content).to.equal('Earlier context\n\nRed, blue');
      }
    });

    it("rejects user images instead of silently dropping them", () => {
      expect(() => mapper.convertFromMessage({
        role: "user",
        content: [{ type: "image", url: "data:image/png;base64,aGk=" }],
      })).to.throw().with.property("code", "unsupported_media_input");
    });
  });

  describe("convertToMessage", () => {
    it("should convert BasicChatMessage with string content to Message", () => {
      const basicMsg = new BasicChatMessage("Hello again", BasicRoles.User);

      const result = mapper.convertToMessage(basicMsg, "conv4");

      expect(result.role).to.equal("user");
      expect(result.conversationId).to.equal("conv4");
      expect(result.content).to.deep.equal([{ type: "text", text: "Hello again" }]);
    });

    it("should convert BasicChatMessage with array content to Message", () => {
      const basicMsg: any = {
        role: "assistant",
        content: [
          { type: "text", text: "Assistant text" },
          { type: "image", url: "img.png" }
        ]
      };

      const result = mapper.convertToMessage(basicMsg, "conv5");

      expect(result.role).to.equal("assistant");
      expect(result.conversationId).to.equal("conv5");
      expect(result.content).to.deep.equal([
        { type: "text", text: "Assistant text" },
        { type: "image", url: "img.png" }
      ]);
    });
  });
});
