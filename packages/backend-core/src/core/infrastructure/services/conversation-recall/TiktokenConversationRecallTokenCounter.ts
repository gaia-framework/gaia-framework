import { injectable } from "inversify";
import { encoding_for_model, type Tiktoken } from "tiktoken";
import type { ConversationRecallTokenCounter } from "../../../domain/services/conversation-recall/ConversationRecallPolicy.js";

@injectable()
export class TiktokenConversationRecallTokenCounter implements ConversationRecallTokenCounter {
  private readonly encoder: Tiktoken = encoding_for_model("gpt-4o");

  count(text: string): number {
    return this.encoder.encode(text).length;
  }

  truncate(text: string, maximumTokens: number): string {
    if (maximumTokens <= 0) return "";
    const encoded = this.encoder.encode(text);
    if (encoded.length <= maximumTokens) return text;
    return new TextDecoder().decode(this.encoder.decode(encoded.slice(0, maximumTokens))).trim();
  }
}

