import type { Message } from '../../../core/domain/models/messages/Message.js';
import type { MessageRepository } from '../../../core/domain/ports/repositories/conversations/MessageRepository.js';
import type { SubagentRepository } from '../../../core/domain/ports/repositories/subagents/SubagentRepository.js';
import type { RunRecoveryProjectionRepository } from '../../../core/domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import Types from '../../../core/infrastructure/di/types.js';
import { allowedPath, requireCode, type Task } from '../../../modules/code/domain/Session.js';
import type { Journal } from '../../../modules/code/infrastructure/persistence/Journal.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';

type Item = {
  id: string;
  role: 'lead' | 'assistant' | 'tool' | 'status';
  text: string;
  at: string;
};

// Use the worker's public messages, never its system prompt, hidden reasoning,
// tool arguments, raw results, approval receipts or internal conversation ID.
export function visibleAgentMessages(message: Message, fallback: Date): Item[] {
  if (message.role !== 'user' && message.role !== 'assistant') return [];
  const at = new Date(message.timestamp ?? fallback).toISOString();
  const result: Item[] = [];
  for (const [index, part] of message.content.entries()) {
    const id = (message.id ?? String(message.sequence)) + '-' + index;
    if ((part.type === 'text' || part.type === 'intermediate_text') && part.text.trim()) {
      result.push({ id, at, role: message.role === 'user' ? 'lead' : 'assistant', text: part.text });
    } else if (part.type === 'tool_invocation' && message.role === 'assistant') {
      let name = part.functionName;
      if (name === 'code_agent_draft') {
        name = draftLabel(part.displayArguments?.value);
      }
      result.push({ id, at, role: 'tool', text: name + ' · ' + part.status });
    }
  }
  return result;
}

function draftLabel(value: unknown) {
  if (value && typeof value === 'object' && 'action' in value && 'path' in value &&
    typeof value.path === 'string' && allowedPath(value.path)) {
    if (value.action === 'read') return 'Read ' + value.path;
    if (value.action === 'write') return 'Edit ' + value.path;
  }
  return 'Workspace';
}

export async function agentThread(
  journal: Journal, task: Task, activity: unknown, id: string, before?: unknown,
) {
  const missing = 'Agent conversation unavailable';
  requireCode(typeof activity === 'string' && activity.length > 0 && activity.length <= 128);
  requireCode(before === undefined ||
    (typeof before === 'string' && /^\d{1,16}$/.test(before) && Number.isSafeInteger(Number(before))),
  'Invalid message cursor');
  const agent = journal.turns.agent(task, activity, id);
  requireCode(agent && task.actor && task.conversation, missing, 404);

  const container = getActiveContainer();
  const worker = await container.get<SubagentRepository>(Types.SubagentRepository).get(task.actor, id);
  requireCode(worker?.userId === task.actor && worker.id === id &&
    worker.parentConversationId === task.conversation, missing, 404);

  const page = await container.get<MessageRepository>(Types.MessageRepository)
    .getMessages(worker.conversationId, {
      includeIntermediate: true,
      limit: 21,
      beforeSequence: before === undefined ? undefined : Number(before),
    });
  const selected = page.slice(-20);
  const messages = selected
    .filter(message => message.conversationId === worker.conversationId)
    .flatMap(message => visibleAgentMessages(message, worker.updatedAt));

  if (agent.team && messages[0]?.role === 'lead' && page.length === selected.length) {
    messages[0].text = messages[0].text.replace(/^Team task [A-Za-z0-9_-]+\s+/, '');
  }

  if (before === undefined && worker.currentRunId && agent.status === 'running') {
    await appendLiveMessages(messages, worker.currentRunId, worker.conversationId, worker.updatedAt);
  }

  const cursor = selected[0]?.sequence;
  return {
    messages,
    before: page.length > selected.length && cursor !== undefined ? String(cursor) : undefined,
  };
}

async function appendLiveMessages(messages: Item[], runId: string, conversation: string, updatedAt: Date) {
  const container = getActiveContainer();
  const projection = await container.get<RunRecoveryProjectionRepository>(Types.RunRecoveryProjectionRepository)
    .getByRunId(runId);
  if (projection?.conversationId === conversation && projection.partialContentItems?.length) {
    const live = visibleAgentMessages({
      id: 'live',
      role: 'assistant',
      content: projection.partialContentItems,
      timestamp: projection.updatedAt,
    }, updatedAt);
    for (const item of live) {
      if (item.text !== messages.at(-1)?.text || item.role !== messages.at(-1)?.role) messages.push(item);
    }
  }
}
