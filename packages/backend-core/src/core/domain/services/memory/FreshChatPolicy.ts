import type { ContextScope } from '../../models/projects/ContextScope.js';

export const freshChatGuidance = 'This is a Fresh chat. Use only this conversation for memory. Saving memories, recalling other chats and updating your identity journal are disabled. If a prior decision or personal fact is missing, briefly explain that earlier chats are unavailable here, even if asked for only a number or name. Never guess or repeat an identifier as the answer. Never imply that you have saved the exchange or will remember it in a future chat.';

export function requireChatMemory(scope: ContextScope): void {
  if (scope.fresh) throw new Error('Memory and cross-chat recall are disabled for this Fresh chat.');
}

const identityFunctions = new Set(['get_adaptive_identity', 'search_self_memories', 'get_self_memory', 'propose_self_memory']);

export function isIdentityFunction(name: string): boolean {
  return identityFunctions.has(name);
}

const memoryReferences = new Set([
  ...identityFunctions,
  'delegation', 'get_briefing', 'plan_next_steps', 'use_routine',
  'list_activity', 'find_work', 'control_tracking', 'get_delegation', 'propose_delegation', 'propose_routine', 'explain_outcome', 'request_delegation_change',
  'find_desk_items', 'prepare_desk_item', 'prepare_desk_mail', 'prepare_desk_action',
  'list_mail_tracking', 'track_mail_reply', 'schedule_mail_briefing', 'cancel_mail_tracking',
  'insights', 'list_insights', 'get_insight_briefing', 'review_situations', 'track_situation_update', 'start_situation', 'show_insight',
  'record_insight_feedback', 'preview_insight_action', 'apply_insight_automation', 'read_linked_commitment',
  'memory', 'create_memory', 'query_memory', 'search_memories', 'update_memory', 'delete_memory',
  'conversationRecall', 'search_conversations', 'get_recent_conversations', 'get_conversation_history',
  'summarize_conversations', 'knowledgeGraph', 'store_user_fact', 'get_user_facts',
]);

export function isMemoryToolReference(name: string): boolean {
  return memoryReferences.has(name);
}

export const onRequestGuidance =
  'Only discuss or look up outstanding work when the user asks about it or clearly follows up on it. Do not volunteer pending work, invitations, reminders or status updates. Other permitted personalization still applies.';

export const spokenExplanationGuidance =
  'When interrupted, stop the explanation. A request to continue speaking resumes only the interrupted explanation, never a task, approval or tool call. Address a clarification first. If the topic is unclear, ask which explanation. Never claim to know exactly what the caller heard.';
