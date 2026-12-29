import { inject, injectable } from "inversify";
import { ChatMessageTransformer } from "../ChatMessageTransformer.js";
import CoreTypes from "../../di/types.js";
import { LLMInputContentItem, Message } from "../../../domain/models/messages/Message.js";
import { ImageUtilityService } from "../../services/media/ImageUtilityService.js";

@injectable()
export class GeminiChatMessageTransformer implements ChatMessageTransformer {
  constructor(
    @inject(CoreTypes.ImageUilityService) private readonly imageUtilService: ImageUtilityService,
  ) { }
  
  async transformChatMessage(
    message: Message<LLMInputContentItem>,
  ): Promise<Message<LLMInputContentItem>> {
    const imageInput = message.content.filter(content => content.type === 'image');
    const imageUrls = imageInput?.filter(content => content.url?.startsWith('http'));
    if (imageUrls) {
      for (const imageUrl of imageUrls) {
        const base64 = await this.imageUtilService.getImageBase64FromUrl(imageUrl.url!);
        imageUrl.url = base64;
      }
    }

    return message;
  }
}
