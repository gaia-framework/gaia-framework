export class LLMContextWindowExceededError extends Error {
  readonly code = "llm_context_window_exceeded";

  constructor() {
    super(
      "The selected model context window is too small for the active instructions, tools, and message. Increase the model context length, reduce enabled tools, or choose a larger-context model.",
    );
    this.name = "LLMContextWindowExceededError";
  }
}
