import {
  ChatCompletionAssistantMessageParam,
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
  ChatCompletionToolMessageParam,
} from "openai/resources/chat/completions.js";
import {
  ChatCompletionMessage,
  ChatCompletionRoles,
  ChatCompletionToolResultMessage,
} from "../../../models/chat/messages/ChatCompletionMessage.js";

export function toOpenAIChatCompletionMessageParam(
  message: ChatCompletionMessage | ChatCompletionToolResultMessage,
): ChatCompletionMessageParam {
  if (message instanceof ChatCompletionToolResultMessage) {
    if (!message.tool_call_id) {
      throw new Error("Chat completion tool result is missing tool_call_id");
    }

    const toolMessage: ChatCompletionToolMessageParam = {
      role: "tool",
      tool_call_id: message.tool_call_id,
      content: toTextContent(message.content),
    };
    return toolMessage;
  }

  switch (message.role) {
    case ChatCompletionRoles.User:
      return { role: "user", content: toUserContent(message.content) };
    case ChatCompletionRoles.System:
      return { role: "system", content: toTextContent(message.content) };
    case ChatCompletionRoles.Assistant: {
      const assistantMessage: ChatCompletionAssistantMessageParam = {
        role: "assistant",
        content: toTextContent(message.content),
        ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
      };
      return assistantMessage;
    }
    default:
      throw new Error(`Unsupported chat completion message role: ${message.role}`);
  }
}

function toUserContent(
  content: ChatCompletionMessage["content"],
): string | ChatCompletionContentPart[] {
  if (typeof content === "string") {
    return content;
  }

  return content.map(part => part.type === "text"
    ? { type: "text", text: part.text }
    : {
        type: "image_url",
        image_url: {
          url: part.image_url.url,
          detail: part.image_url.detail === "low" || part.image_url.detail === "auto"
            ? part.image_url.detail
            : "high",
        },
      });
}

function toTextContent(
  content: ChatCompletionMessage["content"],
): string {
  if (typeof content === "string") {
    return content;
  }

  return content
    .filter(part => part.type === "text")
    .map(part => part.text)
    .join("\n");
}
