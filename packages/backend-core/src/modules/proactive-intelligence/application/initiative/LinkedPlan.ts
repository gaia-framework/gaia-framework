import { z } from 'zod';
import { day, iso, type Candidate } from '../../domain/Insight.js';
import type { Account, Preview } from '../Ports.js';
import type { Authority } from './ChecklistPolicy.js';

export const linkedActions = ['create_reminder', 'create_watcher', 'create_workflow_draft'] as const;
export type LinkedAction = (typeof linkedActions)[number];
export const isLinked = (name: string): name is LinkedAction =>
  linkedActions.some((action) => action === name);
export const targetFunction = {
  create_reminder: 'create_scheduled_task',
  create_watcher: 'create_watcher',
  create_workflow_draft: 'create_workflow',
};
export const applyName = 'apply_insight_automation';
export const readName = 'read_linked_commitment';

export function linkedChoices(owner: Account, c: Candidate, policy: Authority): LinkedAction[] {
  if (!owner.settings.model || !owner.settings.investigate || !policy.model || policy.modelLimit < 2)
    return [];
  return memoryChoices(c);
}

function memoryChoices(c: Candidate): LinkedAction[] {
  if (c.assistantId || c.evidence[0]?.source !== 'learned' || !c.evidence[0]?.messageId) return [];
  if (!z.uuid().safeParse(c.key.split(':')[1]).success) return [];
  if (c.kind === 'commitment' && c.key.startsWith('memory:')) return ['create_reminder', 'create_watcher'];
  if (c.kind === 'automation' && c.key.startsWith('procedure:')) return ['create_workflow_draft'];
  return [];
}

export function automationPlan(c: Candidate, intent: Preview, model: string) {
  const memoryId = c.key.split(':')[1];
  const action = intent.action;
  const at = Number(intent.expires) - 300000;
  if (action === 'create_reminder') {
    return {
      commitmentMemoryId: memoryId,
      executionMode: 'message',
      conversationRoutingPolicy: 'reply_to_origin',
      deliveryChannels: ['conversation'],
      schedule: { dueAt: intent.remindAt ?? iso(at + day / 24), timezone: 'UTC' },
      payload: { kind: 'message', content: [{ text: 'Review this commitment. ' + c.summary }] },
    };
  }
  if (action === 'create_watcher') {
    return {
      commitmentMemoryId: memoryId,
      name: 'Open commitment review',
      observe: { kind: 'tool', function: readName, arguments: { memoryId, after: iso(at + day) } },
      instruction: 'Notify once if this commitment is still open after one day.',
      schedule: { intervalSeconds: 21600 },
      comparison: { field: 'stillOpen', operator: 'equals', value: true },
      repeat: 'once',
      firstCheck: 'evaluate',
      onMatch: 'notify',
      model,
    };
  }
  if (action !== 'create_workflow_draft') throw new Error('Unsupported linked action');
  const check = c.evidence.find((e) => e.label === 'Success check')?.excerpt;
  if (!check) throw new Error('The verification record is unavailable');
  return {
    procedureMemoryId: memoryId,
    name: ('Review · ' + c.summary).slice(0, 160),
    draft: {
      schemaVersion: 1,
      entry: 'procedure',
      nodes: [
        { id: 'procedure', kind: 'transform', value: { literal: c.evidence[0].excerpt } },
        { id: 'verification', kind: 'output', value: { literal: check } },
      ],
      edges: [{ id: 'review', from: 'procedure', outcome: 'success', to: 'verification' }],
    },
  };
}

const reminderTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

export function describePlan(c: Candidate, intent: Preview, policy: Authority) {
  const plan = automationPlan(c, intent, policy.model);
  const details =
    intent.action === 'create_workflow_draft'
      ? 'Create an editable workflow draft containing the procedure and success check. Nothing will run or publish.'
      : plan.schedule?.dueAt
        ? 'Create one reminder in the new conversation for ' +
          reminderTime.format(new Date(plan.schedule.dueAt)) +
          '. No email will be sent.'
        : 'Create a Watcher that checks this commitment every six hours and notifies once if it is still open after one day. No model is used for those checks.';
  return [
    details,
    'Open the new regular chat to review and approve the final automation. Normal chat context and memory apply. The approved resource is managed separately.',
    'Up to two requests to ' +
      policy.model +
      ', 600 output tokens each. Provider charges may apply. The model receives the intent ID. Exact parameters for approval follow.',
    JSON.stringify(plan, null, 2),
  ].join('\n\n');
}
