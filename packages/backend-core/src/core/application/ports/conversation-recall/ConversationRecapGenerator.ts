import type {
  ConversationRecapGeneratorInput,
  ConversationRecapGeneratorOutput,
} from "../../../domain/models/conversation-recall/ConversationRecap.js";

export interface ConversationRecapGenerator {
  validateConfiguration(): void;
  generate(input: ConversationRecapGeneratorInput): Promise<ConversationRecapGeneratorOutput>;
}
