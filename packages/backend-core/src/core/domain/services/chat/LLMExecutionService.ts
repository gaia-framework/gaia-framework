import { LLMExecutionEvent } from "../../models/messages/MessageEvent.js";
import { LLMExecutionRequest } from "../../params/chat/LLMExecutionRequest.js";

export interface LLMExecutionService {
  executeEvents(params: LLMExecutionRequest): AsyncGenerator<LLMExecutionEvent>;
}
