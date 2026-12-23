import type { ToolReference } from '../../models/tools/ToolReference.js';
import { isSubagentTool } from '../../models/subagents/DelegationSettings.js';

const privateContextTools = new Set([
  'memory', 'create_memory', 'query_memory', 'search_memories', 'update_memory', 'delete_memory',
  'conversationRecall', 'search_conversations', 'get_recent_conversations',
  'get_conversation_history', 'summarize_conversations',
  'knowledgeGraph', 'get_user_facts', 'store_user_fact',
]);

/** A task-specific context does not implicitly grant access to other chats or personal memory. */
export function resolveSubagentTools(
  authorized: readonly ToolReference[],
  requested: readonly ToolReference[] = authorized,
): ToolReference[] {
  const allowed = new Set(authorized.map(tool => tool.name));
  const selected = requested.filter(tool => allowed.has(tool.name)
    && !isSubagentTool(tool.name) && !privateContextTools.has(tool.name));

  return [...new Set(selected.map(tool => tool.name))].map(name => ({ name }));
}
