import { createHash } from 'node:crypto';
import type { Assignment, Step } from './Assignment.js';
import { isRelease } from './ReleaseOperation.js';
import { resolvedLabel } from './ReleaseBindings.js';

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// Resource identity is independent of assignment, approval, attempt, project and grant IDs.
// Different payloads for one resource remain a conflict even after a worker restart.
function target(step: Step, label: string): string[] {
  const [, subject, ...parts] = label.split(' ');
  const kind = step.kind;
  const name = subject.toLowerCase();
  switch (kind) {
    case 'remind':
      return [kind, new Date(subject).toISOString(), parts.join(' ').trim()];
    case 'branch':
    case 'apply-patch':
      return ['ref', name, parts.at(-1)!];
    case 'merge':
    case 'workflow':
      return [kind, name];
    case 'publish':
    case 'tag':
    case 'draft-release':
      return [kind, name, parts[0]];
    case 'rerun':
    case 'dispatch':
      return [kind, name, parts[0], parts[1]];
    default:
      return [step.kind, name, ...parts];
  }
}

export function reservation(a: Pick<Assignment, 'steps'>, step: Step) {
  const label = isRelease(step.kind) ? resolvedLabel(a.steps, step) : step.label;
  const key = hash(target(step, label));
  const payload = hash([label, step.version, step.detail, step.patch]);
  return { key, payload };
}
