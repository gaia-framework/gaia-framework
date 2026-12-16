import { supportsRelease } from './ReleaseSteps';
import type { Delegation, DelegationCapabilities } from '@gaia-framework/browser-sdk';

type Plan = Pick<
  Delegation,
  'steps' | 'permission' | 'actions' | 'status' | 'projectId' | 'assistantId' | 'replaces'
>;

const checks = new Set([
  'wait',
  'manual',
  'appointment',
  'workspace',
  'pr',
  'release',
  'npm',
  'consumer',
  'asset',
  'checks',
  'artifact',
  'lock',
  'patch',
  'ready',
  'merged',
  'published',
  'provenance',
  'build',
  'sync',
  'dependency',
]);
const personal = (plan: Plan) => !plan.assistantId && !plan.projectId;
const untouched = (s: Plan['steps'][number]) => !s.authorizedAt && !s.executionId && s.status === 'pending';

function authorize(plan: Plan, caps: DelegationCapabilities) {
  if (plan.replaces) return false;
  if (plan.permission === 'release') {
    return (
      !!caps.releases &&
      plan.status === 'proposed' &&
      plan.steps.every(untouched) &&
      plan.steps.some((s) => supportsRelease(s.kind, caps)) &&
      plan.steps.every((s) => {
        if (checks.has(s.kind)) return !['manual', 'appointment'].includes(s.kind);
        return (
          supportsRelease(s.kind, caps) &&
          !!s.detail.trim() &&
          s.label.startsWith(s.kind + ' ') &&
          (s.kind !== 'apply-patch' || !!s.patch?.trim())
        );
      })
    );
  }
  const last = plan.steps.at(-1);
  return (
    !!caps.selectedReminders &&
    caps.reminders &&
    plan.permission === 'selected' &&
    personal(plan) &&
    plan.status === 'proposed' &&
    last?.kind === 'remind' &&
    last.label.startsWith('remind ') &&
    plan.steps.every(untouched) &&
    plan.steps.slice(0, -1).every((s) => checks.has(s.kind))
  );
}

function approve(plan: Plan, caps: DelegationCapabilities) {
  const step = plan.steps.find((s) => !['verified', 'confirmed'].includes(s.status));
  if (!step || !untouched(step) || plan.status !== 'review' || !step.detail.trim()) return false;
  if (plan.permission === 'selected')
    return (
      !!caps.selectedReminders &&
      caps.reminders &&
      personal(plan) &&
      step.kind === 'remind' &&
      step === plan.steps.at(-1) &&
      plan.steps.slice(0, -1).every((s) => checks.has(s.kind))
    );
  if (plan.permission === 'release' && !caps.releases) return false;
  if (!['review', 'release'].includes(plan.permission)) return false;
  if (supportsRelease(step.kind, caps))
    return step.label.startsWith(step.kind + ' ') && (step.kind !== 'apply-patch' || !!step.patch?.trim());
  if (plan.permission === 'release') return false;
  if (step.kind === 'remind') return personal(plan) && caps.reminders;
  if (step.kind === 'draft-pr') return caps.drafts;
  return (
    step.kind === 'workflow' &&
    caps.workflows &&
    Number.isSafeInteger(step.version) &&
    (step.version ?? 0) > 0
  );
}

export function canChoose(command: string, plan: Plan, caps: DelegationCapabilities) {
  if (!plan.actions.includes(command)) return false;
  if (['pause', 'stop', 'reject', 'check'].includes(command)) return true;
  if (['wrong_result', 'already_resolved', 'bad_timing', 'wrong_context'].includes(command))
    return ['completed', 'uncertain', 'failed'].includes(plan.status);
  if (command === 'acknowledge')
    return plan.status === 'completed' && plan.steps.some((s) => s.kind === 'remind');
  if (command === 'audit') return caps.enabled && plan.status === 'completed';
  if (!caps.enabled) return false;
  if (command === 'start')
    return plan.status === 'proposed' && ['track', 'prepare', 'review'].includes(plan.permission);
  if (command === 'resume') return plan.status === 'paused';
  if (command === 'confirm')
    return (
      plan.status === 'waiting' &&
      plan.steps.find((s) => !['verified', 'confirmed'].includes(s.status))?.kind === 'manual'
    );
  if (caps.mode !== 'execute' || caps.frozen) return false;
  if (command === 'authorize') return authorize(plan, caps);
  return command === 'approve' && approve(plan, caps);
}
