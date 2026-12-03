import { LLMInputContentItem, Message, MessageContentInput } from "../../../domain/models/messages/Message.js";

export interface ChatMessageMapper<InputType = any, OutputType = InputType> {
  convertFromMessage(message: Message<LLMInputContentItem>): InputType;
  convertToMessage(message: OutputType | OutputType[], conversationId?: string): Message<MessageContentInput>;
}
