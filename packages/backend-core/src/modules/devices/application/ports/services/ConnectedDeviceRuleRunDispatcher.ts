import { ContentItem } from "../../../../../core/domain/models/messages/Message.js";

export interface DispatchDeviceRuleRunInput {
  userId: string;
  conversationId: string;
  content: ContentItem[];
  instructions?: string;
  deviceEventWatcherId: string;
  deviceEventId: string;
}

export interface DispatchDeviceRuleRunResult {
  runId: string;
}

export interface ConnectedDeviceRuleRunDispatcher {
  createRunFromDeviceRule(input: DispatchDeviceRuleRunInput): Promise<DispatchDeviceRuleRunResult>;
}
