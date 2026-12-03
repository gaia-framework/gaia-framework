import {
  ResponseFunctionCallOutputItemList,
  ResponseInputItem,
} from "openai/resources/responses/responses.js";

export type OpenAIResponsesFunctionCallOutputValue = ResponseInputItem.FunctionCallOutput['output'];

export function formatOpenAIResponsesFunctionCallOutput(value: unknown): OpenAIResponsesFunctionCallOutputValue {
  if (typeof value === "string") {
    return value;
  }

  if (isResponsesFunctionCallOutputContent(value)) {
    return value;
  }

  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? "null" : serialized;
  } catch {
    return String(value);
  }
}

function isResponsesFunctionCallOutputContent(value: unknown): value is ResponseFunctionCallOutputItemList {
  return Array.isArray(value)
    && value.every(isResponsesFunctionCallOutputContentItem);
}

function isResponsesFunctionCallOutputContentItem(
  value: unknown,
): value is ResponseFunctionCallOutputItemList[number] {
  if (!value || typeof value !== "object") {
    return false;
  }

  const type = (value as { type?: unknown }).type;
  return type === "input_text" || type === "input_image" || type === "input_file";
}
