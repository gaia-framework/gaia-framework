import type { ChatMessage } from '../../../types';

export type CodeInput = { task: string; targetId?: string; model?: string };

export type CodeDraft = CodeInput & { id: string };

export type CodeRequest = { key: string; requestId: string };

// Only the latest Assistant turn can suggest a draft. Text, quoted tool output
// and older turns cannot cause a task to start or choose an execution target.
export function latestCodeDraft(
  messages: readonly Pick<ChatMessage, 'role' | 'content'>[],
): CodeDraft | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'user') return;
    if (message.role !== 'assistant') continue;
    const draft = readDraft(message.content);
    if (draft) return draft;
  }
}

function readDraft(content: ChatMessage['content']): CodeDraft | undefined {
  for (let n = content.length - 1; n >= 0; n--) {
    const item = content[n];
    if (
      item.type !== 'tool_invocation' ||
      item.functionName !== 'prepare_code_task' ||
      item.status !== 'completed' ||
      item.toolId !== 'gaiaCodeDelegation'
    )
      continue;
    const display = item.displayResult;
    if (!display || typeof display !== 'object' || !('value' in display)) continue;
    const value = display.value;
    if (
      !value ||
      typeof value !== 'object' ||
      !('status' in value) ||
      value.status !== 'draft' ||
      !('id' in value) ||
      typeof value.id !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.id) ||
      !('task' in value) ||
      typeof value.task !== 'string' ||
      !value.task.trim() ||
      value.task.length > 1500
    )
      continue;
    return { id: value.id, task: value.task };
  }
}
