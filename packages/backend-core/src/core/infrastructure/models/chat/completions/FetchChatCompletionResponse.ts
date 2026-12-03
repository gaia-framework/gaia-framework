import { createAIExecutionFailure } from "../../../../domain/errors/AIExecutionFailure.js";
import { ChatCompletion } from "./ChatCompletion.js";
import {
  type ChatContentPartsDecoder,
  EmptyChatCompletionResponseError,
  InvalidChatCompletionResponseError,
  validateChatCompletionResponse,
} from "./ChatCompletionResponseValidator.js";

const MAX_CHAT_COMPLETION_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_REJECTION_BYTES = 64 * 1024;

export async function readFetchChatCompletionResponse(
  response: Response,
  decodeParts?: ChatContentPartsDecoder,
): Promise<ChatCompletion> {
  if (!response.ok) {
    if (await isContextOverflowResponse(response)) {
      throw createAIExecutionFailure('llm_context_window_exceeded');
    }

    throw createAIExecutionFailure(
      response.status === 429
        ? "provider_rate_limited"
        : response.status >= 500
          ? "provider_unavailable"
          : "provider_request_rejected",
      { status: response.status },
    );
  }

  try {
    return validateChatCompletionResponse(
      JSON.parse(await readBoundedText(response, MAX_CHAT_COMPLETION_RESPONSE_BYTES)) as unknown,
      decodeParts,
    );
  } catch (error) {
    if (error instanceof EmptyChatCompletionResponseError) throw createAIExecutionFailure("llm_response_incomplete");

    if (error instanceof InvalidChatCompletionResponseError || error instanceof SyntaxError) {
      throw createAIExecutionFailure("provider_request_rejected", {
        category: "invalid_response",
      });
    }
    throw error;
  }
}

async function isContextOverflowResponse(response: Response): Promise<boolean> {
  if (response.status !== 400 && response.status !== 413) return false;

  try {
    const body: unknown = JSON.parse(await readBoundedText(response, MAX_REJECTION_BYTES));

    if (!body || typeof body !== 'object' || !('error' in body)
      || !body.error || typeof body.error !== 'object' || !('code' in body.error)) return false;

    return body.error.code === 'context_length_exceeded' || body.error.code === 'input_too_long';
  } catch (error) {
    // Malformed/oversized vendor errors remain generic; cancellation and transport
    // failures must retain their identity instead of becoming retryable overflows.
    if (error instanceof InvalidChatCompletionResponseError || error instanceof SyntaxError) return false;

    throw error;
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel();
    throw new InvalidChatCompletionResponseError();
  }

  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new InvalidChatCompletionResponseError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(combined);
}
