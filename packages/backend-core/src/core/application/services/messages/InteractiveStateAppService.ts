import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { Message } from '../../../domain/models/messages/Message.js';
import type {
  InteractiveAnswerScope,
  InteractiveAnswerState,
  InteractiveStateRepository,
} from '../../../domain/ports/repositories/conversations/InteractiveStateRepository.js';
import CoreTypes from '../../../infrastructure/di/types.js';

// Read only the control metadata from a persisted result. Never use arguments,
// client-provided layouts, labels or free-form text as the source of authority.
const section = z.object({ kind: z.string(), items: z.array(z.unknown()).max(16) });
const node = section.extend({
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
    .refine(id => id !== 'root' && id !== 'prototype' && !Object.hasOwn(Object.prototype, id)),
  value: z.string().max(700),
});
const answer = z.discriminatedUnion('version', [
  z.object({ version: z.literal(1), sections: z.array(section).min(1).max(4) }),
  z.object({ version: z.literal(2), nodes: z.array(node).min(1).max(48) }),
]);
type Control = z.infer<typeof node>;

function readControls(content: Message['content'], invocationId: string) {
  const matches = content.filter(item => item.type === 'tool_invocation' && item.toolInvocationId === invocationId);
  const invocation = matches[0];
  if (matches.length !== 1 || invocation.type !== 'tool_invocation' || invocation.status !== 'completed' || invocation.pendingApproval
    || invocation.toolId !== 'interactiveAnswers' || invocation.functionName !== 'present_ui') return;

  const result = invocation.displayResult;
  if (!result || [result.collapsed, result.redactions].some(flags =>
    flags !== undefined && (!Array.isArray(flags) || flags.length > 0))) return;

  const { data } = answer.safeParse(result.value);
  if (!data) return;

  const nodes = data.version === 2 ? data.nodes : data.sections.map((entry, index) => ({
    id: 'section' + index, kind: entry.kind === 'checklist' ? entry.kind : '', items: entry.items, value: '',
  }));
  const byId = new Map(nodes.map(entry => [entry.id, entry]));
  if (byId.size === nodes.length) return byId;
}

function validSlider(settings: string, value: string): boolean {
  const parts = settings.split('|').map(Number);
  const [initial, min, max, step] = parts;
  const position = Number(value);
  if (parts.length !== 4 || !parts.every(Number.isFinite) || min >= max || step <= 0
    || initial < min || initial > max || !Number.isFinite(position) || String(position) !== value
    || position < min || position > max) return false;

  const ticks = (position - min) / step;
  return Number.isFinite(ticks) && Math.abs(ticks - Math.round(ticks)) <= 1e-7;
}

function validSelection(control: Control | undefined, value: string): boolean {
  if (!control || typeof value !== 'string') return false;

  switch (control.kind) {
    case 'checklist':
      return value.length === control.items.length && /^[01]+$/.test(value);
    case 'checkbox':
      return value === 'true' || value === 'false';
    case 'select':
    case 'options':
      return /^(?:0|[1-9]\d?)$/.test(value) && Number(value) < control.items.length;
    case 'slider':
      return validSlider(control.value, value);
    default:
      return false;
  }
}

@injectable()
export class InteractiveStateAppService {
  constructor(@inject(CoreTypes.InteractiveStateRepository) private readonly repository: InteractiveStateRepository) {}

  async resolve(scope: InteractiveAnswerScope, update?: InteractiveAnswerState): Promise<InteractiveAnswerState> {
    const stored = await this.repository.load(scope);
    const controls = stored && readControls(stored.content, scope.invocationId);
    if (!stored || !controls) throw new AppError(404, 'Interactive answer not found.');

    const values = update?.values ?? stored.state.values;
    const valid = Object.entries(values).every(([id, value]) => validSelection(controls.get(id), value));
    if (!update) {
      // A revised or redacted control must never replay a now-invalid value.
      return valid ? stored.state : { revision: stored.state.revision, values: {} };
    }

    if (!valid) throw new AppError(400, 'Invalid interactive answer selection.');
    if (update.revision !== stored.state.revision || !await this.repository.replace(scope, update)) {
      throw new AppError(409, 'This answer changed on another device. Reload the latest selections.');
    }

    return { revision: update.revision + 1, values };
  }
}
