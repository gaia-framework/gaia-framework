import { z } from "zod";
import {
  CONVERSATION_RECAP_MAXIMUM_CITATIONS,
  CONVERSATION_RECAP_MAXIMUM_CLAIMS,
  CONVERSATION_RECAP_MAXIMUM_CONFLICTS,
  CONVERSATION_RECAP_MAXIMUM_QUOTE_CHARACTERS,
} from "../../../../../../../domain/services/conversation-recall/ConversationRecapPolicy.js";

const CitationSchema = z.strictObject({
  messageId: z.string().trim().min(1).max(128),
  quote: z.string().trim().min(1).max(CONVERSATION_RECAP_MAXIMUM_QUOTE_CHARACTERS),
});

const CitedItemSchema = z.strictObject({
  text: z.string().trim().min(1).max(1_000),
  citations: z.array(CitationSchema).min(1).max(CONVERSATION_RECAP_MAXIMUM_CITATIONS),
});

const ConflictSchema = CitedItemSchema.extend({
  citations: z.array(CitationSchema).min(2).max(CONVERSATION_RECAP_MAXIMUM_CITATIONS),
});

export const ConversationRecapOutputSchema = z.strictObject({
  claims: z.array(CitedItemSchema).max(CONVERSATION_RECAP_MAXIMUM_CLAIMS),
  conflicts: z.array(ConflictSchema).max(CONVERSATION_RECAP_MAXIMUM_CONFLICTS),
});
