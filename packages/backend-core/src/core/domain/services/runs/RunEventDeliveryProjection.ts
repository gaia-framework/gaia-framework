import { projectApprovalPreviewEnvelopeForDelivery, projectPendingRunApprovalForDelivery } from './RunApprovalDeliveryProjection.js';
import type { RunEvent } from '../../models/runs/RunEvent.js';
import type { RunRecoverySnapshot } from '../../models/runs/RunRecoverySnapshot.js';
import { projectDisplayItemsForDelivery, projectMessageContentForDelivery, projectToolInvocationForDelivery } from '../messages/MessageContentDeliveryProjection.js';

/** Project the known public display envelopes, never an opaque provider continuation. */
export function projectRunEventForDelivery(event: RunEvent): RunEvent {
  if (!isRecord(event.payload)) return event;
  const payload = event.type === 'approval.required'
    ? projectApprovalPreviewEnvelopeForDelivery(event.payload) as Record<string, unknown> : event.payload;
  return { ...event, payload: {
    ...payload,
    ...('toolInvocation' in payload ? { toolInvocation: projectToolInvocationForDelivery(payload.toolInvocation) } : {}),
    ...('message' in payload ? { message: projectMessage(payload.message) } : {}),
    ...(Array.isArray(payload.contentItems) ? { contentItems: projectDisplayItemsForDelivery(payload.contentItems) } : {}),
  } };
}

export function projectRunRecoveryForDelivery(snapshot: RunRecoverySnapshot): RunRecoverySnapshot {
  return { ...snapshot,
    ...(snapshot.pendingApproval ? { pendingApproval: projectPendingRunApprovalForDelivery(snapshot.pendingApproval) } : {}),
    partialMessage: snapshot.partialMessage ? {
    ...snapshot.partialMessage,
    contentItems: projectMessageContentForDelivery(snapshot.partialMessage.contentItems),
  } : null };
}

function projectMessage(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const message = { ...value };
  delete message.conversationSources;
  if (Array.isArray(message.content)) message.content = projectDisplayItemsForDelivery(message.content);
  return message;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
