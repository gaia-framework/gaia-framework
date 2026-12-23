import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ConversationRepository } from '../../../../../src/core/domain/ports/repositories/conversations/ConversationRepository.js';
import type { MessageRepository } from '../../../../../src/core/domain/ports/repositories/conversations/MessageRepository.js';
import type { VoiceSessionRepository } from '../../../../../src/core/domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceRunAdmission } from '../../../../../src/core/application/services/voice/runs/VoiceRunAdmission.js';

export interface SubagentVoiceAdmissionResult {
  runId: string;
  sessionId: string;
  taskId: string;
}

/** Prepared service admission only: no simulated voice provider, audio or client configure path. */
export async function admitSubagentFixtureVoiceRun(
  conversationId: string,
  supportsSubagents: boolean | undefined,
  supportsAgentTeams: boolean | undefined,
  services: {
    conversations: ConversationRepository;
    messages: MessageRepository;
    sessions: VoiceSessionRepository;
    admission: VoiceRunAdmission;
  },
): Promise<SubagentVoiceAdmissionResult> {
  const conversation = await services.conversations.getConversationById(conversationId);

  assert(conversation?.userId, 'Fixture voice admission requires an owned conversation');
  const { userId } = conversation;
  const runId = randomUUID();
  const sessionId = randomUUID();
  const taskId = randomUUID();
  const now = Date.now();
  const tools = [{ name: 'approval_safe_context_lookup' }, { name: 'approval_required_calculator' }];
  const session = {
    sessionId,
    userId,
    conversationId,
    epoch: 1,
    generation: 1,
    ...(supportsSubagents === undefined ? {} : { supportsSubagents }),
    ...(supportsAgentTeams === undefined ? {} : { supportsAgentTeams }),
    modelId: 'subagent-fixture/voice-boundary',
    voice: 'fixture',
    tools,
    status: 'active' as const,
    contextRevision: 1,
    startedAt: now,
    updatedAt: now,
    ownerId: 'subagent-fixture',
    leaseExpiresAt: now + 300_000,
    recordingStatus: 'off' as const,
    usageComplete: false,
  };
  const trigger = await services.messages.save({
    id: randomUUID(),
    conversationId,
    role: 'user',
    content: [{ type: 'text', text: 'Complete the two fixture tasks and follow up.' }],
  });

  assert(trigger.id);
  await services.sessions.create(session);
  assert(await services.sessions.claimDelegation(session, {
    id: taskId,
    taskId,
    sessionId,
    epoch: 1,
    providerDelegationId: taskId,
    offsetMs: 0,
    contextRevision: 1,
    taskRevision: 1,
    status: 'claimed',
    runId,
    triggerMessageId: trigger.id,
    resultDelivered: false,
  }));
  const admitted = await services.admission.createVoiceRun({
    runId,
    userId,
    conversationId,
    triggerMessageId: trigger.id,
    sessionId,
    taskId,
    contextRevision: 1,
    taskRevision: 1,
    tools,
    supportsSubagents,
    supportsAgentTeams,
  });

  assert.equal(admitted.runId, runId);

  return { runId, sessionId, taskId };
}
