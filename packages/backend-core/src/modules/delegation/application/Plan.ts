import { isRelease, operation, linkedPatch } from '../domain/ReleaseOperation.js';
import { bindings, validateBindings } from '../domain/ReleaseBindings.js';
import { patchTarget } from '../domain/PatchTarget.js';
import { validRelease } from './ReleaseGrant.js';
import { effect } from '../domain/Assignment.js';
import { releaseGate } from '../domain/ReleaseGate.js';
import { appointmentReference } from './AppointmentAudit.js';
import { preview, permitted } from './Effects.js';
import { z } from 'zod';
import { AppError } from '../../../shared/types/errorTypes.js';
import { tracker, reserved } from '../../proactive-intelligence/domain/continuity/Tracking.js';
import type { Step, Scope, Permission } from '../domain/Assignment.js';
import type { Capabilities, Evidence } from './Ports.js';
import type { Proposal } from './Input.js';

export function allowed(c: Capabilities, p: Permission) {
  if (p === 'release') return c.enabled && c.mode === 'execute' && !!c.releases;
  if (p === 'selected') return !!c.selectedReminders && permitted(c, 'remind');
  return (
    c.enabled &&
    c.mode !== 'off' &&
    (p === 'track' || c.mode === 'execute' || (c.mode === 'prepare' && p === 'prepare'))
  );
}
const invalid = (message: string) => new AppError(400, message);
async function step(
  owner: string,
  p: Proposal,
  label: string,
  expires: number,
  proof: Evidence,
  c: Capabilities,
  before: Step[],
): Promise<Step> {
  const status = 'pending';
  if (/^appointment\b/i.test(label)) {
    const [kind, id, revision, date, ...rest] = label.split(' ');
    if (
      kind !== 'appointment' ||
      p.projectId ||
      p.assistantId ||
      !appointmentReference(label) ||
      !id ||
      !/^[1-9]\d{0,14}$/.test(revision) ||
      !z.iso.datetime({ offset: true }).safeParse(date).success ||
      rest.length
    )
      throw invalid('Choose a current meeting from personal Insights.');
    return {
      label,
      status,
      kind: 'appointment',
      detail: 'Recheck the selected calendar event and its original time.',
    };
  }
  if (/^workspace\b/i.test(label)) {
    if (!label.startsWith('workspace ') || !z.uuid().safeParse(label.slice(10)).success)
      throw invalid('Choose the ID of a workspace run.');
    return {
      label,
      status,
      kind: 'workspace',
      detail: 'Verify recorded workspace test evidence. This does not run new commands.',
    };
  }
  let concrete: string;
  try {
    concrete = validateBindings(before, label);
  } catch {
    throw invalid('Reference a matching earlier PR draft or release step in this repository.');
  }
  const [verb, repo, ...parts] = label.split(' ');
  if (isRelease(verb.toLowerCase())) {
    const parsed = operation(label);
    if (!parsed) throw invalid('Use the exact release step format with full commit IDs and pinned targets.');
    if (!['review', 'release'].includes(p.permission) || !permitted(c, parsed.kind))
      throw invalid('Choose a permitted release operation and a review or release plan.');
    const snapshot = await preview(owner, p, parsed.kind, label, proof);
    if (parsed.kind === 'apply-patch' && !('patch' in snapshot && snapshot.patch))
      throw invalid('Complete and review the private patch first.');
    return { label, status, kind: parsed.kind, ...snapshot };
  }
  if (verb === 'patch') {
    if (p.permission === 'track' || p.permission === 'selected' || !patchTarget(label))
      throw invalid(
        'Use patch owner/repository commit [workspace] package@version in a preparation or change plan.',
      );
    return {
      label,
      status,
      kind: 'patch',
      detail:
        'Prepare and validate a private dependency diff. Public npm receives dependency names and versions for resolution. No push.',
    };
  }
  try {
    const gate = releaseGate(concrete);
    if (gate)
      return {
        label,
        status,
        kind: gate.kind,
        detail: 'Verify the pinned GitHub target using your current repository access.',
      };
  } catch (error) {
    if (error instanceof RangeError) throw invalid(error.message);
    throw error;
  }
  if (verb === 'checks' || verb === 'asset' || verb === 'lock') {
    const valid =
      verb === 'checks'
        ? tracker('pr ' + concrete.split(' ')[1]) && /^[a-f0-9]{40}$/.test(parts[0]) && parts.length >= 2
        : verb === 'asset'
          ? tracker('release ' + repo + ' ' + parts[0]) &&
            (parts.length === 2 || (parts.length === 3 && /^sha256:[a-f0-9]{64}$/.test(parts[2])))
          : tracker('consumer ' + repo + ' ' + parts[0]) && parts.length === 1;
    if (!valid) throw invalid('Provide an exact repository, version or commit, and check or asset name.');
    return { label, status, kind: verb, detail: 'Requires fresh GitHub evidence for this repository.' };
  }
  if (verb === 'remind' || verb === 'draft-pr') {
    if (
      (p.permission !== 'review' &&
        !(p.permission === 'release' && verb === 'draft-pr') &&
        !(p.permission === 'selected' && verb === 'remind')) ||
      !permitted(c, verb)
    )
      throw invalid('This change requires review and an enabled connector.');
    return { label, status, kind: verb, ...(await preview(owner, p, verb, label, proof)) };
  }
  if (verb === 'artifact') {
    if (
      !repo ||
      tracker('npm ' + repo)?.kind !== 'npm' ||
      parts.length !== 1 ||
      !/^sha512-[a-zA-Z0-9+/]{86}==$/.test(parts[0])
    )
      throw invalid('Use artifact name@version sha512-digest with a full integrity value.');
    return {
      label,
      kind: 'artifact',
      status,
      detail: 'Verify the public npm tarball against the pinned SHA-512 integrity value.',
    };
  }
  const target = tracker(label);
  if (target)
    return {
      label,
      status,
      kind: target.kind,
      detail: 'Requires a fresh source check and authorized Insights investigations.',
    };
  if (reserved(label)) throw invalid('Use an exact PR, release, npm or consumer reference.');
  if (/^wait\b/i.test(label)) {
    const at = z.iso.datetime({ offset: true }).safeParse(label.slice(5));
    if (!at.success || Date.parse(at.data) >= expires)
      throw invalid('Use wait followed by a timestamp before expiry, including a time zone.');
    return { label, status, kind: 'wait', detail: 'Wait until ' + at.data };
  }
  if (/^workflow\b/i.test(label)) {
    const id = z.uuid().safeParse(label.slice(9));
    if (!permitted(c, 'workflow') || !id.success || p.permission !== 'review' || p.assistantId)
      throw invalid('Choose Review and a published workflow in the same project.');
    return { label, status, kind: 'workflow', ...(await preview(owner, p, 'workflow', label, proof)) };
  }
  return { label, status, kind: 'manual', detail: 'Only your confirmation can complete this step.' };
}
export async function plan(owner: string, p: Proposal, proof: Evidence, c: Capabilities, expires: number) {
  const max = c.maxSteps;
  if (p.permission === 'release' && (p.replaces || !p.steps?.length))
    throw invalid('Review a new explicit release plan with at least one action.');
  if (
    p.permission === 'selected' &&
    (p.assistantId ||
      p.projectId ||
      !p.steps?.length ||
      p.replaces ||
      !p.steps.at(-1)?.startsWith('remind ') ||
      p.steps.filter((label) => label.startsWith('remind ')).length !== 1)
  )
    throw invalid('Choose one personal reminder as the final step of a new assignment.');
  const scope: Scope = { projectId: p.projectId, assistantId: p.assistantId, goalId: p.goalId };
  const goal = scope.goalId ? await proof.goal(owner, scope) : undefined;
  if (scope.goalId && !goal) throw invalid('Choose an active goal in this destination.');
  if (!p.steps?.length && !goal?.length)
    return [
      {
        label: p.objective,
        kind: 'manual',
        status: 'pending',
        detail: 'Only your confirmation can complete this step.',
      } as Step,
    ];
  const labels = p.steps?.length ? p.steps : (goal ?? []);
  if (labels.length > max || new Set(labels).size !== labels.length)
    throw invalid('Provide up to ' + max + ' distinct steps.');
  const steps: Step[] = [];
  for (const line of labels) {
    const { label, dependsOn } = splitDependencies(line, steps.length);
    if (steps.some((s) => canonical(s.label) === canonical(label)))
      throw invalid('Each step must be distinct.');
    const fromPatch = linkedPatch(steps, label);
    const parsed: Step =
      fromPatch &&
      proof.linkedDraft &&
      ['review', 'release'].includes(p.permission) &&
      permitted(c, 'draft-pr')
        ? {
            label,
            kind: 'draft-pr',
            status: 'pending',
            detail: await proof.linkedDraft(owner, p, label, fromPatch),
          }
        : await step(owner, p, label, expires, proof, c, steps);
    if (dependsOn) {
      if (effect(parsed) || ['manual', 'wait'].includes(parsed.kind))
        throw invalid('Only read checks and private preparations may specify dependencies.');
      for (const bound of bindings(steps, label).values()) {
        if (!dependsOn.includes(steps.indexOf(bound) + 1))
          throw invalid('Include the referenced step in this check’s dependencies.');
      }
      parsed.dependsOn = dependsOn;
    }
    steps.push(parsed);
  }
  if (p.permission === 'release' && !validRelease(steps, c))
    throw invalid('Use only exact release actions, checks and waits.');
  return steps;
}

function canonical(label: string) {
  const [kind, repo, ...args] = label.split(' ');
  return repo && (kind === 'draft-pr' || isRelease(kind))
    ? [kind, repo.toLowerCase(), ...args].join(' ')
    : label;
}

/** Only earlier step numbers are valid, so no cycle or missing reference can reach the worker. */
function splitDependencies(line: string, previous: number) {
  if (!/^after (?:none|[0-9,]+)\s*:/i.test(line)) return { label: line };
  const match = /^after (none|[1-9]\d?(?:,[1-9]\d?)*): (\S.*)$/.exec(line);
  if (!match) throw invalid('Use after 1,2: followed by a check.');
  const dependsOn = match[1] === 'none' ? [] : match[1].split(',').map(Number);
  if (dependsOn.some((i) => i > previous) || dependsOn.length !== new Set(dependsOn).size)
    throw invalid('Reference each earlier step only once. Forward references and cycles are unavailable.');
  return { label: match[2], dependsOn };
}
