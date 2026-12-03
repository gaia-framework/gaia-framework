import { LLMSettings } from "../../../../domain/models/llms/LLMSettings.js";
import { ToolReference } from "../../../../domain/models/tools/ToolReference.js";
import { ChatCompletion } from "./ChatCompletion.js";

/**
 * Represents a request for a chat completion.
 *
 * @param messages - An array of chat messages to be processed.
 * @param model - The language model to be used for generating the chat completion.
 * @param tools - Optional tools that can be used during the chat completion process.
 * @param settings - Optional settings for the language model.
 * @returns A promise that resolves to a `ChatCompletion`.
 */
export type ChatCompletionRequest<TProviderMessage> = (
  messages: readonly TProviderMessage[],
  model: string,
  tools?: readonly ToolReference[] | null,
  settings?: LLMSettings | null,
  abortSignal?: AbortSignal | null,
) => Promise<ChatCompletion>;

export type ChatCompletionStreamRequest<TProviderMessage, TProviderChunk> = (
  messages: readonly TProviderMessage[],
  model: string,
  tools?: readonly ToolReference[] | null,
  settings?: LLMSettings | null,
  abortSignal?: AbortSignal | null,
) => Promise<AsyncIterable<TProviderChunk>>;
