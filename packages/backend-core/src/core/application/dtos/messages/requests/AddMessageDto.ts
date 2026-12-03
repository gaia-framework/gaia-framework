import type { MessageContentInput } from "../../../../domain/models/messages/Message.js";
import { MessageRealtimeMetadataDto } from "../responses/MessageDto.js";

export interface AddMessageDto {
  content: MessageContentInput[];
  role: string;
  conversationId: string;
  realtime?: MessageRealtimeMetadataDto | null;
}
