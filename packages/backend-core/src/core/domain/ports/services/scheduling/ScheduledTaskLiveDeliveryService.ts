import { DeliveryChannel } from "../../../models/tasks/TaskDefinition.js";
import { Message } from "../../../models/messages/Message.js";

export interface ScheduledTaskLiveDeliveryRequest {
  deliveryAttemptId: string;
  deliveryAttemptNumber: number;
  taskDefinitionId: string;
  userId: string;
  conversationId: string;
  message: Message;
  preferredChannels: DeliveryChannel[];
}

export interface ScheduledTaskLiveDeliveryResult {
  delivered: boolean;
  outcome?: 'delivered' | 'skipped' | 'retryable_failure' | 'failed' | 'outcome_unknown';
  skippedReason?: string;
  errorCode?: string;
}

export interface ScheduledTaskLiveDeliveryService {
  deliver(request: ScheduledTaskLiveDeliveryRequest): Promise<ScheduledTaskLiveDeliveryResult>;
}
