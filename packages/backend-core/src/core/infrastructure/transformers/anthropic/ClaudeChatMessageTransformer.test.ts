import { expect } from "chai";
import sinon from "sinon";
import { ClaudeChatMessageTransformer } from "./ClaudeChatMessageTransformer.js";
import { ImageUtilityService } from "../../services/media/ImageUtilityService.js";
import { LLMInputContentItem, Message } from "../../../domain/models/messages/Message.js";
import { ImageUtilityServiceImpl } from "../../services/media/ImageUtilityServiceImpl.js";

describe("ClaudeChatMessageTransformer", () => {
  let imageUtilService: sinon.SinonStubbedInstance<ImageUtilityService>;
  let transformer: ClaudeChatMessageTransformer;

  beforeEach(() => {
    imageUtilService = sinon.createStubInstance(ImageUtilityServiceImpl);
    transformer = new ClaudeChatMessageTransformer(imageUtilService);
  });

  describe("transformChatMessage", () => {
    it("should transform image URLs to base64", async () => {
      imageUtilService.getImageBase64FromUrl.resolves("base64string");
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "text", text: "Hello" },
          { type: "image", url: "http://example.com/image.png" }
        ]
      };

      const result = await transformer.transformChatMessage(message);

      expect(result.content[1]).to.deep.equal({ type: "image", url: "base64string" });
      expect(imageUtilService.getImageBase64FromUrl.calledOnceWithExactly("http://example.com/image.png")).to.equal(true);
    });

    it("should not transform non-http image URLs", async () => {
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "image", url: "blob://bucket/key" }
        ]
      };

      const result = await transformer.transformChatMessage(message);

      expect(result.content[0]).to.deep.equal({ type: "image", url: "blob://bucket/key" });
      expect(imageUtilService.getImageBase64FromUrl.notCalled).to.equal(true);
    });

    it("should handle messages with no image content", async () => {
      const message: Message<LLMInputContentItem> = {
        role: "assistant",
        content: [
          { type: "text", text: "Just text" }
        ]
      };

      const result = await transformer.transformChatMessage(message);

      expect(result.content[0]).to.deep.equal({ type: "text", text: "Just text" });
      expect(imageUtilService.getImageBase64FromUrl.notCalled).to.equal(true);
    });

    it("should handle multiple http image URLs", async () => {
      imageUtilService.getImageBase64FromUrl.onFirstCall().resolves("base64img1");
      imageUtilService.getImageBase64FromUrl.onSecondCall().resolves("base64img2");
      const message: Message<LLMInputContentItem> = {
        role: "user",
        content: [
          { type: "image", url: "http://img1.com" },
          { type: "image", url: "http://img2.com" }
        ]
      };

      const result = await transformer.transformChatMessage(message);

      expect(result.content[0]).to.deep.equal({ type: "image", url: "base64img1" });
      expect(result.content[1]).to.deep.equal({ type: "image", url: "base64img2" });
      expect(imageUtilService.getImageBase64FromUrl.calledTwice).to.equal(true);
    });
  });
});
