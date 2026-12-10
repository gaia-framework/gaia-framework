import type { ContextScope } from '../../models/projects/ContextScope.js';

export function requireChatMemory(scope: ContextScope): void {
  if (scope.fresh) throw new Error('Memory and cross-chat recall are disabled for this Fresh chat.');
}

const memoryReferences = new Set([
  'memory', 'create_memory', 'query_memory', 'search_memories', 'update_memory', 'delete_memory',
  'conversationRecall', 'search_conversations', 'get_recent_conversations', 'get_conversation_history',
  'summarize_conversations', 'knowledgeGraph', 'store_user_fact', 'get_user_facts',
]);

export function isMemoryToolReference(name: string): boolean {
  return memoryReferences.has(name);
}
