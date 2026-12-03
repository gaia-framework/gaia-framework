import type Anthropic from "@anthropic-ai/sdk";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";

export function ensureAnthropicTerminalResponse(
  stopReason: Anthropic.Messages.StopReason | null,
): void {
  if (stopReason === "end_turn" || stopReason === "stop_sequence") return;
  throw new LLMResponseIncompleteError(
    stopReason ? `anthropic_${stopReason}` : "anthropic_missing_stop_reason",
  );
}

export function getAnthropicTextContent(
  blocks: readonly Anthropic.Messages.ContentBlock[],
): Anthropic.Messages.TextBlockParam[] {
  return blocks
    .filter((block): block is Anthropic.Messages.TextBlock => block.type === "text")
    .map(block => ({
      type: "text",
      text: block.text,
    }));
}
