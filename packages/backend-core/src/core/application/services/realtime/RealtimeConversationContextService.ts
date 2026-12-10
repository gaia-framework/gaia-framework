import { Message } from "../../../domain/models/messages/Message.js";
import { RealtimeTimelineReplay } from "../../../domain/models/realtime/RealtimeTimelineReplay.js";

export interface RealtimeConversationContextInput {
  userId: string;
  conversationId?: string | null;
  instructions?: string | null;
  useUserInstructions?: boolean;
  model?: string | null;
}

export interface RealtimeConversationContext {
  instructions: string;
  checkMemory?:()=>Promise<boolean>;
  conversationHistory: Message[];
  timelineReplay: RealtimeTimelineReplay;
}

export interface RealtimeConversationContextService {
  prepareContext(input: RealtimeConversationContextInput): Promise<RealtimeConversationContext>;
}
