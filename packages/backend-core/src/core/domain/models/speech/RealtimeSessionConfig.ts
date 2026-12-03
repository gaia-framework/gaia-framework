import { ToolReference } from "../tools/ToolReference.js";
import { Message } from "../messages/Message.js";
import { RealtimeTimelineReplay } from "../realtime/RealtimeTimelineReplay.js";

export interface RealtimeSessionConfig {
  instructions?: string | null;
  useUserInstructions?: boolean;
  tools?: ToolReference[] | null;
  useAudio?: boolean;
  model?: string;
  voice?: string;
  conversationHistory?: Message[];
  timelineReplay?: RealtimeTimelineReplay;
}
