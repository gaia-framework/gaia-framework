import {
  LLMInputContentItem,
  Message,
  TextContentItem,
} from "../../../../../../domain/models/messages/Message.js";

export interface PreparedOpenAIResponsesInput {
  messages: Message<LLMInputContentItem>[];
  instructions?: string | null;
}

export function prepareOpenAIResponsesInput(
  messages: readonly Message<LLMInputContentItem>[],
  explicitInstructions?: string | null,
): PreparedOpenAIResponsesInput {
  const inputMessages = messages.filter(message => message.role !== 'system');
  if (explicitInstructions !== undefined && explicitInstructions !== null) {
    return { messages: inputMessages, instructions: explicitInstructions };
  }

  const systemInstructions = messages
    .filter(message => message.role === 'system')
    .map(message => message.content
      .filter(isSystemInstructionText)
      .map(item => item.text)
      .join('\n'))
    .filter(text => text.length > 0)
    .join('\n\n');

  return {
    messages: inputMessages,
    instructions: systemInstructions || explicitInstructions,
  };
}

function isSystemInstructionText(item: LLMInputContentItem): item is TextContentItem {
  return item.type === 'text';
}
