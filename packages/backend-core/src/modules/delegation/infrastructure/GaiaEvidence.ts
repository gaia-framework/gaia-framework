import { resolvedLabel } from '../domain/ReleaseBindings.js';
import { isRelease } from '../domain/ReleaseOperation.js';
import type { ReleaseOperations } from './operations/ReleaseOperations.js';
import { createHash } from 'node:crypto';
import type { ReminderDelivery } from '../../../core/application/services/tasks/ReminderDelivery.js';
import type { Reminder } from './Reminder.js';
import type { RepositoryAction } from './RepositoryAction.js';
import type { Knex } from 'knex';
import { packageEvidence } from './PackageEvidence.js';
import { appointmentReference } from '../application/AppointmentAudit.js';
import { calendarGate } from './CalendarGate.js';
import { readWorkspaceChecks } from './PreparationWorkspace.js';
import type { WorkflowService } from '../../workflows/application/WorkflowService.js';
import type { InsightService } from '../../proactive-intelligence/application/InsightService.js';
import { AppError } from '../../../shared/types/errorTypes.js';
import type { Assignment, Scope, Step } from '../domain/Assignment.js';
import type { Evidence } from '../application/Ports.js';

const destination = (s: Scope) => ({ projectId: s.projectId ?? null, assistantId: s.assistantId ?? null });
export class GaiaEvidence implements Evidence {
  constructor(
    private readonly insights: InsightService,
    private readonly workflows: WorkflowService,
    private readonly db: Knex,
    private readonly reminders: Reminder,
    private readonly github: RepositoryAction,
    private readonly deliveries?: ReminderDelivery,
    private readonly operations?: ReleaseOperations,
  ) {}
  valid(owner: string, s: Scope) {
    return this.insights.validScope(owner, destination(s));
  }
  async repositories(owner: string, a: Assignment, repos: string[]) {
    const grants = await this.github.selected(owner, a, repos);
    if (grants.length !== new Set(repos).size) throw new AppError(403, 'Repository access unavailable.');
    return grants;
  }
  async delivery(owner: string, a: Assignment, s: Step) {
    if (!s.executionId || s.kind !== 'remind' || !s.authorizedAt) return;
    if ((await this.reminders.receipt(owner, a, s)) !== s.executionId) return;
    return this.deliveries?.sentAt(owner, s.executionId, Date.parse(s.label.split(' ')[1]));
  }
  appointments(owner: string) {
    return this.insights.delegationAppointments(owner);
  }
  async visible(owner: string, a: Assignment) {
    if (a.calendarGrants?.length) {
      const current = await this.insights.delegationCalendars(owner);
      if (a.calendarGrants.some((id) => !current.includes(id))) return false;
    }
    // Stored grants are opaque binding identifiers. Do not enumerate a provider for every Activity row.
    if (!a.repositoryGrants?.length) return true;
    const current = await this.insights.delegationRepositories(owner, a);
    return a.repositoryGrants.every((id) => current.includes(id));
  }
  private async linkedGoal(owner: string, s: Scope) {
    const d = destination(s);
    return (await this.insights.delegationGoals(owner)).find(
      (g) =>
        g.id === s.goalId &&
        g.state === 'active' &&
        g.projectId === d.projectId &&
        g.assistantId === d.assistantId,
    );
  }
  async goal(owner: string, s: Scope) {
    const goal = await this.linkedGoal(owner, s);
    return goal?.steps.filter((step) => !step.done).map((step) => step.label);
  }
  async goalDigest(owner: string, s: Scope) {
    const goal = await this.linkedGoal(owner, s);
    if (!goal) return;
    // Pin the owner's revision and ordered milestone content, never an account-wide
    // settings revision or transient investigation observations.
    const content = [
      owner,
      goal.id,
      goal.projectId,
      goal.assistantId,
      goal.changedAt,
      goal.title,
      goal.targetAt,
      goal.steps.map(({ label, done, minutes }) => [label, done, minutes]),
      ...(goal.links?.length
        ? [goal.links.map((link) => [link.fingerprint, link.sourceDigest, link.relation, link.excluded])]
        : []),
    ];
    return createHash('sha256').update(JSON.stringify(content)).digest('hex');
  }
  async observe(owner: string, a: Assignment, labels: string[]) {
    const repos = labels
      .filter((s) =>
        /^(checks|asset|lock|patch|ready|merged|sync|dependency|build|published|provenance|consumer|release|pr) /.test(
          s,
        ),
      )
      .map((s) => s.split(' ')[1].split('#')[0].toLowerCase());
    if (repos.length) {
      const grants = await this.github.selected(owner, a, repos);
      if (grants.length !== new Set(repos).size || !(await this.visible(owner, a)))
        throw new AppError(403, 'Repository access unavailable.');
      a.repositoryGrants = [...new Set([...(a.repositoryGrants ?? []), ...grants])];
    }
    const workspace = labels.filter((s) => s.startsWith('workspace '));
    const calendar = labels.filter((s) => s.startsWith('appointment '));
    const release = labels.filter((s) =>
      /^(checks|asset|lock|patch|ready|merged|sync|dependency|build|published|provenance) /.test(s),
    );
    const provider = labels.filter(
      (s) => !workspace.includes(s) && !calendar.includes(s) && !release.includes(s),
    );
    const checks = new Map<string, { done: boolean; detail: string; patch?: string }>();
    if (provider.length) {
      const found = await this.insights.checkDelegation(owner, {
        ...destination(a),
        id: a.id,
        title: a.objective,
        state: 'active',
        changedAt: Date.parse(a.updatedAt),
        steps: provider.map((label) => ({
          label: label.startsWith('artifact ') ? 'npm ' + label.split(' ')[1] : label,
          done: false,
        })),
      });
      for (const label of provider) {
        const artifact = label.startsWith('artifact ');
        const key = artifact ? 'npm ' + label.split(' ')[1] : label;
        const result = found.get(key);
        if (!result) continue;
        if (result.done && (artifact || key.startsWith('npm '))) {
          checks.set(label, await packageEvidence(label, AbortSignal.timeout(15000)));
        } else checks.set(label, result);
      }
    }
    for (const label of release) {
      const step = a.steps.find((x) => x.label === label);
      const concrete = step ? resolvedLabel(a.steps, step) : label;
      const result = await this.github.verify(owner, a, concrete).catch(() => undefined);
      if (result) checks.set(label, result);
    }
    const direct = calendar.some((label) => appointmentReference(label)?.id.length === 43)
      ? await this.appointments(owner)
      : undefined;
    for (const label of calendar) {
      const target = appointmentReference(label);
      if (target?.id.length === 43) {
        if (a.projectId || a.assistantId || !a.calendarGrants) continue;
        const matches = direct?.items.filter(
          (e) => e.key === target.id && a.calendarGrants?.includes(e.source),
        );
        if (matches?.length !== 1) continue;
        const startsAt = matches[0].startsAt;
        const done = Date.parse(startsAt) === target.starts && target.starts > Date.now();
        checks.set(label, {
          done,
          detail: done
            ? 'Calendar occurrence verified for ' + startsAt + '.'
            : 'The appointment time changed. Review the plan.',
        });
        continue;
      }
      const found = await calendarGate(this.insights, owner, a, label);
      if (found) checks.set(label, found);
    }
    if (workspace.length)
      for (const [label, result] of await readWorkspaceChecks(this.db, owner, a, workspace))
        checks.set(label, result);
    return checks;
  }
  async workflow(owner: string, s: Scope, id: string) {
    const w = await this.workflows.get(owner, id).catch(() => undefined);
    if (
      !w?.publishedVersion ||
      s.assistantId ||
      w.status !== 'active' ||
      w.projectId !== destination(s).projectId
    )
      throw new AppError(400, 'Choose an active, published workflow in this destination.');
    const version = await this.workflows.version(owner, w.id, w.publishedVersion);
    const nodes = version.definition.nodes.map((n) => (n.kind === 'tool' ? n.function.name : n.kind));
    return { version: w.publishedVersion, name: w.name + ' (' + nodes.join(', ') + ')' };
  }
  async inherit(owner: string, a: Assignment, id: string) {
    const source = await this.releases().source(owner, a, id);
    a.repositoryGrants = [...new Set([...(a.repositoryGrants ?? []), ...(source.repositoryGrants ?? [])])];
    if (source.calendarGrants?.length)
      a.calendarGrants = [...new Set([...(a.calendarGrants ?? []), ...source.calendarGrants])];
  }
  linkedDraft(owner: string, scope: Scope, label: string, step: Step) {
    return this.github.linkedDraft(owner, scope, label, step);
  }
  private releases() {
    if (!this.operations) throw new AppError(403, 'Release operations unavailable.');
    return this.operations;
  }
  releasePreview(owner: string, scope: Scope, label: string) {
    return this.releases().preview(owner, scope, label);
  }
  releaseBlocker(owner: string, a: Assignment, s: Step) {
    return this.releases().blocker(owner, a, s);
  }
  async preview(owner: string, scope: Scope, kind: Step['kind'], label: string) {
    if (kind === 'remind') return this.reminders.preview(owner, scope, label);
    if (kind === 'draft-pr') return this.github.preview(owner, scope, label);
    throw new AppError(403, 'Unsupported operation.');
  }
  async dispatch(owner: string, a: Assignment, s: Step) {
    if (a.goalId && (!a.goalDigest || (await this.goalDigest(owner, a)) !== a.goalDigest))
      throw new AppError(409, 'The linked goal changed. Review the plan again.');
    const verify = async () => {
      if (
        !(await this.valid(owner, a)) ||
        !(await this.visible(owner, a)) ||
        (a.goalId && a.goalDigest !== (await this.goalDigest(owner, a)))
      )
        throw new AppError(409, 'Authorization changed.');
    };
    if (isRelease(s.kind)) return this.releases().dispatch(owner, a, s, verify);
    if (s.kind === 'remind') return this.reminders.dispatch(owner, a, s);
    if (s.kind === 'draft-pr')
      return this.github.dispatch(
        owner,
        a,
        s,
        this.operations
          ? async (grant) => {
              await verify();
              await this.releases().checkFence(owner, a, grant);
            }
          : undefined,
      );
    const execution = await this.workflows.start(
      owner,
      s.label.slice(9),
      { version: s.version, input: {} },
      'delegation-' + a.id + '-' + a.steps.indexOf(s),
    );
    return execution.id;
  }
  async receipt(owner: string, a: Assignment, s: Step) {
    if (isRelease(s.kind)) return this.releases().receipt(owner, a, s);
    if (s.kind === 'remind') return this.reminders.receipt(owner, a, s);
    if (s.kind === 'draft-pr') return this.github.receipt(owner, a, s);
    if (!s.version) return;
    const receipt = await this.workflows.receipt(
      owner,
      s.label.slice(9),
      s.version,
      'delegation-' + a.id + '-' + a.steps.indexOf(s),
    );
    return receipt?.id;
  }
  async inspect(owner: string, id: string, s: Step, a: Assignment) {
    if (isRelease(s.kind)) return this.releases().inspect(owner, id, a, s);
    if ((await this.receipt(owner, a, s)) !== id) return 'unknown';
    if (s.kind === 'remind') return this.reminders.inspect(owner, id);
    if (s.kind === 'draft-pr') return 'completed';
    return (await this.workflows.execution(owner, id)).status;
  }
  async cancel(owner: string, id: string, s: Step) {
    if (s.kind === 'remind') return this.reminders.cancel(owner, id, s.label);
    if (s.kind !== 'workflow') return;
    await this.workflows.cancel(owner, id, 'delegation-stop-' + id);
  }
}
