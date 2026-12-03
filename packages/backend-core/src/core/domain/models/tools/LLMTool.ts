import { ChatCompletionTool } from "../../../infrastructure/models/chat/completions/ChatCompletion.js";
import { FunctionToolSchema } from "./schemas/FunctionToolSchema.js";

/**
 * Represents a tool that can be either a ChatCompletionTool or a RealtimeApiTool.
 * This type is used to define the possible tools available for language model operations.
 */
export type LLMTool = ChatCompletionTool | RealtimeApiTool;

/**
 * Represents a tool for real-time API interactions.
 * 
 * @typedef {Object} RealtimeApiTool
 * @property {'function'} type - Specifies that the tool is of type 'function'.
 * @extends FunctionToolSchema
 */
export type RealtimeApiTool = {
  type: 'function';
} & FunctionToolSchema;
