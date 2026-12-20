import type { ChatContentItem, ChatMessage, ToolInvocationContentItem } from '../../../types';
import { isInteractiveAnswer } from '../../../utils/toolPresentation';
import { parseAnswer, type Answer } from './answerSchema';
import { parseComposition, type Composition } from './composition';

export type AppendedAnswer = {
  result: { value: Composition };
  calls: ToolInvocationContentItem[];
};

export function completedAnswer(item: ChatContentItem): item is ToolInvocationContentItem {
  return item.type === 'tool_invocation' && isInteractiveAnswer(item)
    && item.status === 'completed' && !item.pendingApproval;
}

type AnswerDocument = Answer | Composition;
const perMessage = { calls: 4, nodes: 64, items: 160, bytes: 32 * 1024 } as const;
const encoder = new TextEncoder();

// Count completed calls *before* combining adjacent sections. Stop at the first
// excess call, so streaming a longer reply never displaces earlier controls.
function budgetAnswers(content: readonly ChatContentItem[]) {
  const documents = new Map<ToolInvocationContentItem, AnswerDocument | undefined>();
  const invocations = new Set<string>();
  let limitedAt: ToolInvocationContentItem | undefined;
  let calls = 0;
  let nodes = 0;
  let items = 0;
  let bytes = 0;

  for (const item of content) {
    if (!completedAnswer(item)) continue;
    if (++calls > perMessage.calls) {
      limitedAt = item;
      break;
    }

    const id = item.toolInvocationId;
    if (!id || invocations.has(id)) {
      documents.set(item, undefined);
      continue;
    }
    invocations.add(id);
    const answer = parseComposition(item.displayResult) ?? parseAnswer(item.displayResult);
    if (answer) {
      const entries = answer.version === 1 ? answer.sections : answer.nodes;
      nodes += entries.length;
      for (const entry of entries) items += entry.items.length;
      bytes += encoder.encode(JSON.stringify(answer)).length;
      if (nodes > perMessage.nodes || items > perMessage.items || bytes > perMessage.bytes) {
        limitedAt = item;
        break;
      }
    }
    documents.set(item, answer);
  }
  return { documents, limitedAt };
}

function independentAnswer(answer?: AnswerDocument) {
  if (answer?.version !== 2) return;

  // A reference must not start reading a different call's input after a merge.
  const ids = new Set(answer.nodes.map(node => node.id));
  for (const [, id] of JSON.stringify(answer.nodes).matchAll(/\{([A-Za-z]\w{0,39})\}/g)) {
    if (!ids.has(id)) return;
  }
  return answer;
}

// Scan the original order so hidden content still separates independent answers.
// Keep each invocation in the message for its stable key, annotations and details.
export function planAnswers(content: readonly ChatContentItem[]) {
  const { documents, limitedAt } = budgetAnswers(content);
  const groups = new Map<ToolInvocationContentItem, AppendedAnswer>();
  if (documents.size < 2) return { documents, groups, limitedAt };
  let group: AppendedAnswer | undefined;
  for (const item of content) {
    if (item === limitedAt) break;
    const answer = item.type === 'tool_invocation' && item.toolInvocationId && independentAnswer(documents.get(item));
    if (!answer) {
      group = undefined;
      continue;
    }
    if (group && group.result.value.title === answer.title && !answer.revises
      && !group.calls.some(call => call.toolInvocationId === item.toolInvocationId)) {
      const nodes = [...group.result.value.nodes, ...answer.nodes];
      const combined = parseComposition({ value: { ...group.result.value, nodes } });
      if (combined) {
        group.result = { value: combined };
        group.calls.push(item);
        groups.set(group.calls[0], group);
        groups.set(item, group);
        continue;
      }
    }
    group = { result: { value: answer }, calls: [item] };
  }
  return { documents, groups, limitedAt };
}

export function messageAnswers(message: ChatMessage) {
  if (message.role !== 'assistant' || message.voice || message.realtime?.source?.sessionId) return;
  if (!message.content.some(completedAnswer)) return;
  return planAnswers(message.content);
}
