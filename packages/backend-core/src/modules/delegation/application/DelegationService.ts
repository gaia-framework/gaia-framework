import { reconsiderOnSave } from './continuity/Assistance.js';
import { DeliveryWorker } from './Delivery.js';
import { isRelease, actionSummary } from '../domain/ReleaseOperation.js';
import { validRelease, grantRelease, currentGrant } from './ReleaseGrant.js';
import { permitted, preview } from './Effects.js';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { AppError } from '../../../shared/types/errorTypes.js';
import {
  actions,
  atChangeLimit,
  outcomeConcern,
  changeLimit,
  item,
  effect,
  transition,
  time,
  view,
  terminal,
  pending,
  type Assignment,
  type Scope,
} from '../domain/Assignment.js';
import { sampleOutcome } from './OutcomeAudit.js';
import { feedback } from '../domain/Assignment.js';
import { appointmentReference, inspectAppointment, nextAppointmentAudit } from './AppointmentAudit.js';
import { plan, allowed } from './Plan.js';
import { evaluate, retry, prerequisites } from './Reconcile.js';
import type { Capabilities, Store, Evidence, OwnerSettings } from './Ports.js';
import type { Proposal } from './Input.js';
const unavailable = () => new AppError(404, 'Assignment unavailable.');
const stale = () => new AppError(409, 'This plan changed. Refresh Activity before continuing.');
const digest = (code: string) => createHash('sha256').update(code.toUpperCase()).digest('hex');
const day = 86400000;
interface Change {
  command: string;
  revision: number;
  requestId: string;
}
export class DelegationService {
  private readonly delivery: DeliveryWorker;
  constructor(
    readonly store: Store,
    readonly proof: Evidence,
    readonly capabilities: Capabilities,
    private readonly clock = Date.now,
    changed: (owner: string, a: Assignment) => Promise<void> = async () => {},
    private readonly controls: { frozen: () => boolean; dailyLimit: number } = {
      frozen: () => false,
      dailyLimit: 20,
    },
  ) {
    this.delivery = new DeliveryWorker(store, clock, this.visible.bind(this), changed);
  }
  async settings(owner: string) {
    const policy = await this.store.policy(owner);
    const today = time(this.clock()).slice(0, 10);
    return {
      ...this.capabilities,
      metrics: await this.store.metrics?.(owner, this.clock()),
      frozen: policy.frozen || this.controls.frozen(),
      policyRevision: policy.revision,
      contextAvailable: this.capabilities.context,
      contextAllowed: policy.contextAllowed !== false,
      context: this.capabilities.context && policy.contextAllowed !== false,
      dailyChangeLimit: this.controls.dailyLimit,
      dailyChangesUsed: policy.day === today ? (policy.used ?? 0) : 0,
      ownerDailyLimit: policy.ownerDailyLimit ?? null,
    };
  }
  async policy(owner: string, input: OwnerSettings & { revision: number; frozen: boolean }) {
    if (input.ownerDailyLimit != null && input.ownerDailyLimit > this.controls.dailyLimit)
      throw new AppError(400, 'Choose a daily limit within the server allowance.');
    if (!input.frozen && this.controls.frozen())
      throw new AppError(403, 'Changes are suspended by this deployment.');
    if (!(await this.store.setPolicy(owner, input.revision, input.frozen, input))) throw stale();
    return this.settings(owner);
  }
  async authorized(owner: string, scope: Scope) {
    if (!(await this.proof.valid(owner, scope))) throw unavailable();
  }
  async visible(owner: string, a: Assignment) {
    if (!(await this.proof.valid(owner, a))) return false;
    return this.proof.visible ? this.proof.visible(owner, a) : true;
  }
  // Conversational summaries keep their small response budget even when a
  // user's oldest SQL window contains only work from other destinations.
  async recent(owner: string, accepts: (a: Assignment) => boolean) {
    const selected: ReturnType<typeof item>[] = [];
    const batches = this.store.scan?.(owner, 400) ?? [await this.store.list(owner)];
    const compare = (a: Pick<Assignment, 'id' | 'updatedAt'>, b: Pick<Assignment, 'id' | 'updatedAt'>) =>
      b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
    for await (const batch of batches) {
      for (const a of batch.filter(accepts).sort(compare)) {
        if (selected.length === 15 && compare(a, selected[14]) >= 0) break;
        if (!(await this.visible(owner, a))) continue;
        selected.push(item(a));
        selected.sort(compare);
        if (selected.length > 15) selected.pop();
      }
    }
    return selected;
  }

  async read(owner: string, id: string) {
    const a = await this.store.load(owner, id);
    if (!a || !(await this.visible(owner, a))) throw unavailable();
    return a;
  }
  private async detail(owner: string, a: Assignment) {
    const current = view(a);
    if (a.status !== 'completed' || !this.proof.delivery) return current;
    const reminders = a.steps.filter((s) => s.kind === 'remind' && s.executionId);
    if (!reminders.length) return current;
    let sent = 0;
    for (const step of reminders) {
      const at = await this.proof.delivery(owner, a, step).catch(() => undefined);
      if (!at) continue;
      sent++;
      const index = a.steps.indexOf(step);
      current.steps[index] = {
        ...current.steps[index],
        detail:
          'Delivered to the dedicated chat at ' +
          at +
          (a.acknowledgedAt
            ? '. Acknowledged by you at ' + a.acknowledgedAt + '.'
            : '. Awaiting your acknowledgment.'),
      };
    }
    if (sent === reminders.length && !a.acknowledgedAt) current.actions.push('acknowledge');
    return current;
  }
  async get(owner: string, id: string) {
    return this.detail(owner, await this.read(owner, id));
  }
  private async previous(owner: string, scope: Scope, ref: { id: string; revision: number }) {
    const previous = await this.read(owner, ref.id);
    if (
      previous.status !== 'paused' ||
      previous.revision !== ref.revision ||
      previous.projectId !== scope.projectId ||
      previous.assistantId !== scope.assistantId ||
      previous.steps.some((s) => s.authorizedAt)
    )
      throw stale();
    return previous;
  }
  async appointments(owner: string) {
    if (!allowed(this.capabilities, 'track') || !this.proof.appointments) throw unavailable();
    const { items, incomplete } = await this.proof.appointments(owner);
    const sorted = items.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    return {
      items: sorted.slice(0, 100).map(({ key, title, startsAt }) => ({
        label: 'appointment ' + key + ' 1 ' + startsAt,
        title,
        startsAt,
      })),
      incomplete: incomplete || items.length > 100,
    };
  }

  private async bindAppointments(owner: string, a: Assignment) {
    const selected = a.steps
      .filter((s) => s.kind === 'appointment')
      .map((s) => appointmentReference(s.label))
      .filter((t) => t?.id.length === 43);
    if (!selected.length) return;
    const result = await this.proof.appointments?.(owner);
    const grants = new Set<string>();
    for (const target of selected) {
      const matched = result?.items.filter(
        (e) => target && e.key === target.id && target.starts === Date.parse(e.startsAt),
      );
      if (target?.revision !== 1 || matched?.length !== 1) throw stale();
      grants.add(matched[0].source);
    }
    a.calendarGrants = [...grants];
  }

  async propose(owner: string, p: Proposal) {
    const a = await this.prepareProposal(owner, p);
    await this.store.create(owner, a);
    await this.proposalCreated(owner, a);
    return view(a);
  }
  async proposalCreated(owner: string, a: Assignment) {
    await this.notify(owner, a);
  }
  async prepareProposal(owner: string, p: Proposal) {
    if (!allowed(this.capabilities, p.permission))
      throw new AppError(403, 'This delegation level is disabled.');
    await this.authorized(owner, p);
    const now = this.clock(),
      expires = p.expiresAt ? Date.parse(p.expiresAt) : now + 7 * day;
    if (expires <= now || expires > now + 90 * day)
      throw new AppError(400, 'Choose a future expiry within 90 days.');
    const previous = p.replaces ? await this.previous(owner, p, p.replaces) : undefined;
    const goalDigest = p.goalId ? await this.proof.goalDigest?.(owner, p) : undefined;
    if (p.goalId && this.proof.goalDigest && !goalDigest) throw unavailable();
    const steps = await plan(owner, p, this.proof, this.capabilities, expires);
    const a: Assignment = {
      id: randomUUID(),
      objective: p.objective,
      permission: p.permission,
      // A client omitting the limit on revision must not silently raise the owner's ceiling.
      changeLimit: p.changeLimit ?? (previous ? changeLimit(previous) : steps.filter(effect).length),
      steps,
      expiresAt: time(expires),
      projectId: p.projectId,
      assistantId: p.assistantId,
      goalId: p.goalId,
      goalDigest,
      replaces: p.replaces,
      revision: 1,
      createdAt: time(now),
      updatedAt: time(now),
      status: 'proposed',
      detail: '',
      events: [],
      requests: [],
      failures: 0,
    };
    await this.bindAppointments(owner, a);
    const targets = [
      ...new Set(
        steps
          .filter(
            (s) =>
              isRelease(s.kind) ||
              [
                'draft-pr',
                'checks',
                'asset',
                'lock',
                'patch',
                'ready',
                'merged',
                'sync',
                'dependency',
                'build',
                'published',
                'provenance',
                'consumer',
                'release',
                'pr',
              ].includes(s.kind),
          )
          .map((s) => s.label.split(' ')[1].split('#')[0].toLowerCase()),
      ),
    ];
    if (targets.length && this.proof.repositories)
      a.repositoryGrants = await this.proof.repositories(owner, a, targets);
    for (const step of steps)
      if (step.kind === 'apply-patch') await this.proof.inherit?.(owner, a, step.label.split(' ')[2]);
    transition(a, now, 'proposed', 'Review the plan before starting. Nothing is running.', now + day);
    return a;
  }
  private async notify(owner: string, a: Assignment) {
    await this.delivery.changed(owner, a);
  }
  private async save(owner: string, a: Assignment, lease?: string) {
    a.revision++;
    a.updatedAt = time(this.clock());
    // An optional suggestion must never interfere with recording a receipt.
    if (this.capabilities.planning?.enabled)
      await reconsiderOnSave(owner, a, this.store, this.capabilities).catch(() => {
        delete a.planningDecision;
      });
    if (!(await this.store.save(owner, a, lease))) throw stale();
    await this.notify(owner, a);
  }
  private expired(a: Assignment) {
    return (
      Date.parse(a.expiresAt) <= this.clock() ||
      (a.status === 'proposed' && Date.parse(a.createdAt) + day <= this.clock())
    );
  }
  async change(owner: string, id: string, c: Change) {
    const a = await this.read(owner, id);
    const key = c.command + ':' + c.revision;
    const prior = a.requests.find((r) => r.id === c.requestId);
    if (prior?.key === key) return this.detail(owner, a);
    if (prior || a.revision !== c.revision) throw stale();
    const available = c.command === 'acknowledge' ? (await this.detail(owner, a)).actions : actions(a);
    if (!available.includes(c.command)) throw stale();
    a.requests = [{ id: c.requestId, key }, ...a.requests.slice(0, 63)];
    if (c.command === 'acknowledge') {
      a.acknowledgedAt = time(this.clock());
      a.events.unshift({ at: a.acknowledgedAt, message: 'You acknowledged delivery to chat.' });
      await this.save(owner, a);
      return this.detail(owner, a);
    }
    if (Object.hasOwn(feedback, c.command)) {
      a.feedback = c.command as keyof typeof feedback;
      a.events.unshift({ at: time(this.clock()), message: 'Your feedback: ' + feedback[a.feedback] + '.' });
      await this.save(owner, a);
      return this.detail(owner, a);
    }
    if (c.command === 'audit') {
      if (!allowed(this.capabilities, a.permission) || this.expired(a)) throw stale();
      a.auditEnabled = true;
      a.nextCheckAt = time(this.clock());
      a.events.unshift({ at: a.nextCheckAt, message: 'Daily read-only follow-up enabled until expiry.' });
      await this.save(owner, a);
      return this.detail(owner, a);
    }
    if (c.command === 'stop' && a.status === 'completed') {
      delete a.auditEnabled;
      a.detail = outcomeConcern(a)
        ? 'Follow-up stopped. The latest check did not confirm the original outcome.'
        : 'Follow-up stopped. The original report is unchanged.';
      delete a.auditWarning;
      delete a.nextCheckAt;
      a.events.unshift({
        at: time(this.clock()),
        message: 'Follow-up checks stopped. Previously scheduled work is unchanged.',
      });
      await this.save(owner, a);
      return this.detail(owner, a);
    }
    if (['reject', 'stop'].includes(c.command)) return this.stop(owner, a);
    if (!allowed(this.capabilities, a.permission) && c.command !== 'pause')
      throw new AppError(403, 'Delegation disabled.');
    if (this.expired(a)) throw stale();
    const now = this.clock();
    if (c.command === 'approve') return this.approve(owner, a);
    if (c.command === 'authorize') {
      if (a.permission === 'release') {
        const policy = await this.store.policy(owner);
        if (
          this.controls.frozen() ||
          policy.frozen ||
          a.replaces ||
          !validRelease(a.steps, this.capabilities) ||
          a.steps.some((s) => s.status !== 'pending' || s.authorizedAt || s.executionId)
        )
          throw stale();
        grantRelease(a, policy.revision, now);
      } else await this.grantReminder(owner, a, now);
    }
    if (c.command === 'pause') {
      delete a.reminderGrant;
      delete a.releaseGrant;
      transition(a, now, 'paused', 'Paused by you.');
    } else {
      const s = pending(a);
      if (c.command === 'confirm' && s?.kind === 'manual') {
        s.status = 'confirmed';
        s.detail = 'Confirmed by you.';
        s.verifiedAt = time(now);
      }
      await this.run(owner, a, now);
    }
    if (c.command === 'start' && a.replaces) {
      const prior = await this.previous(owner, a, a.replaces);
      transition(prior, this.clock(), 'stopped', 'Replaced by a newly reviewed plan.');
      prior.revision++;
      prior.updatedAt = a.updatedAt = time(this.clock());
      a.revision++;
      if (!(await this.store.replace(owner, prior, a))) throw stale();
      await this.notify(owner, prior);
      await this.notify(owner, a);
    } else await this.save(owner, a);
    return this.continueGranted(owner, a);
  }
  private async grantReminder(owner: string, a: Assignment, now: number) {
    const last = a.steps.at(-1);
    const policy = await this.store.policy(owner);
    if (
      this.controls.frozen() ||
      policy.frozen ||
      a.permission !== 'selected' ||
      last?.kind !== 'remind' ||
      a.steps.filter(effect).length !== 1 ||
      a.projectId ||
      a.assistantId
    )
      throw stale();
    const pinned = await preview(owner, a, last.kind, last.label, this.proof);
    if (pinned.detail !== last.detail || this.expired(a)) throw stale();
    a.reminderGrant = { policyRevision: policy.revision, label: last.label, at: time(now) };
    a.events.unshift({ at: time(now), message: 'You authorized one personal reminder after these checks.' });
  }
  private async continueGranted(owner: string, a: Assignment) {
    const grant = a.reminderGrant;
    const step = pending(a);
    if (a.status !== 'review' || !step || step.authorizedAt) return view(a);
    const release = a.releaseGrant && currentGrant(a, this.capabilities, a.policyRevision ?? -1);
    const reminder =
      grant &&
      a.permission === 'selected' &&
      step.kind === 'remind' &&
      step.label === grant.label &&
      a.policyRevision === grant.policyRevision;
    if (!release && !reminder) return view(a);
    const reviewRevision = a.revision;
    try {
      return await this.approve(owner, a);
    } catch (error) {
      // If admission did not commit, withdraw the grant so a later sweep or UTC
      // rollover cannot silently retry an approval that just failed.
      const row = await this.store.load(owner, a.id);
      if (!row || row.revision !== reviewRevision || row.status !== 'review') throw error;
      delete row.reminderGrant;
      transition(
        row,
        this.clock(),
        'paused',
        release
          ? 'Release authorization stopped. Check access, change limits and the current evidence before reviewing each remaining action.'
          : 'Reminder authorization stopped. Check the destination, time and daily change limit before approving again.',
      );
      await this.save(owner, row);
      return view(row);
    }
  }
  private async stop(owner: string, a: Assignment) {
    delete a.releaseGrant;
    const active = a.steps.find((s) => s.status === 'running');
    transition(
      a,
      this.clock(),
      'stopped',
      active
        ? 'Stopped further steps. Already dispatched work may still take effect. Check the destination.'
        : 'Stopped by you.',
    );
    await this.save(owner, a);
    if (active?.executionId)
      await this.proof.cancel(owner, active.executionId, active).catch(() => undefined);
    return view(a);
  }
  private async approve(owner: string, a: Assignment) {
    const s = pending(a);
    if (!s || s.authorizedAt || s.executionId || !effect(s) || !permitted(this.capabilities, s.kind))
      throw stale();
    if (
      a.permission !== 'review' &&
      !(a.permission === 'release' && (isRelease(s.kind) || s.kind === 'draft-pr')) &&
      !(a.permission === 'selected' && s.kind === 'remind' && this.capabilities.selectedReminders)
    )
      throw stale();
    const rule = await this.store.policy(owner);
    if (this.controls.frozen() || rule.frozen)
      throw new AppError(403, 'Changes are frozen for this account.');
    if ((a.policyRevision ?? 0) !== rule.revision)
      throw new AppError(409, 'Permissions changed. Check the plan again.');
    const reviewed = a.steps.slice(0, a.steps.indexOf(s)).map((step) => step.detail);
    const verified = await prerequisites(owner, a, this.proof, this.clock());
    if (!verified || pending(a) !== s || reviewed.some((detail, index) => detail !== a.steps[index].detail)) {
      if (a.status === 'uncertain' || a.status === 'paused') {
        a.requests = a.requests.filter((r) => r.key !== 'approve:' + a.revision);
        await this.save(owner, a);
      }
      throw stale();
    }
    if (s.kind === 'merge' && (!this.proof.releaseBlocker || (await this.proof.releaseBlocker(owner, a, s))))
      throw stale();
    const check = await preview(owner, a, s.kind, s.label, this.proof);
    if (
      check.detail !== s.detail ||
      ('patch' in check && check.patch !== s.patch) ||
      ('version' in check && check.version !== s.version) ||
      this.expired(a)
    )
      throw stale();
    // Commit the dispatch fence before leaving the process. A lost receipt must never repeat an effect.
    delete a.reminderGrant;
    s.authorizedAt = time(this.clock());
    s.status = 'running';
    transition(
      a,
      this.clock(),
      'running',
      isRelease(s.kind)
        ? 'Authorized to ' + actionSummary(s.label) + '.'
        : 'Approved by you. Dispatching this action.',
      this.clock() + (isRelease(s.kind) ? 300000 : 120000),
    );
    const stamp = time(this.clock());
    a.revision++;
    a.updatedAt = stamp;
    const result = await this.store.admit(
      owner,
      a,
      rule.revision,
      stamp.slice(0, 10),
      this.controls.dailyLimit,
    );
    if (result === 'duplicate' || result === 'conflict') {
      const previous = await this.read(owner, a.id);
      if (previous.revision !== a.revision - 1) throw stale();
      delete previous.reminderGrant;
      previous.requests = a.requests;
      previous.changeBlocked = result;
      transition(
        previous,
        this.clock(),
        'paused',
        result === 'duplicate'
          ? 'Another assignment already requested this change. Check its outcome in Activity. No repeat was sent.'
          : 'A previous assignment reserved this target with different details. Review it in Activity. No change was sent.',
      );
      await this.save(owner, previous);
      return view(previous);
    }
    if (result === 'limited')
      throw new AppError(429, 'Daily delegated change limit reached. Check again after midnight UTC.');
    if (result !== 'ok') throw stale();
    await this.notify(owner, a);
    try {
      const current = await this.store.load(owner, a.id);
      const policy = await this.store.policy(owner);
      if (
        this.controls.frozen() ||
        policy.frozen ||
        policy.revision !== rule.revision ||
        !current ||
        current.revision !== a.revision ||
        this.expired(current) ||
        !(await this.visible(owner, current))
      )
        throw stale();
      s.executionId = await this.proof.dispatch(owner, a, s);
      transition(
        a,
        this.clock(),
        'running',
        'Action accepted. Waiting for verification.',
        this.clock() + 5000,
      );
    } catch {
      transition(
        a,
        this.clock(),
        'uncertain',
        'Dispatch outcome unknown. Inspect the destination. GAIA will not repeat it.',
        this.clock() + 60000,
      );
    }
    try {
      await this.save(owner, a);
    } catch (err) {
      if (s.executionId && (await this.store.load(owner, a.id))?.status === 'stopped')
        await this.proof.cancel(owner, s.executionId, s);
      throw err;
    }
    return view(a);
  }
  private async run(owner: string, a: Assignment, now: number) {
    try {
      await evaluate(owner, a, this.proof, now);
      const auditAt = nextAppointmentAudit(a, now);
      if (auditAt) {
        a.nextCheckAt = time(auditAt);
        a.detail =
          'Reminder scheduled. GAIA will check for changes before the meeting. Stop checks here or edit the reminder in Tasks.';
      }
      if (a.status === 'review' && atChangeLimit(a))
        transition(
          a,
          now,
          'paused',
          'Assignment change limit reached. Review earlier effects before making another plan.',
        );
      if (a.status === 'paused') {
        delete a.reminderGrant;
        delete a.releaseGrant;
      }
      if (a.status === 'review') {
        const policy = await this.store.policy(owner);
        a.policyRevision = policy.revision;
        if (this.controls.frozen() || policy.frozen || !currentGrant(a, this.capabilities, policy.revision))
          delete a.releaseGrant;
        if (this.controls.frozen() || policy.frozen || policy.revision !== a.reminderGrant?.policyRevision)
          delete a.reminderGrant;
      }
    } catch (error) {
      if (a.steps.some((s) => s.status === 'running'))
        transition(a, now, 'uncertain', 'Waiting for independent evidence. No repeat.', now + 60000);
      else if (
        error instanceof AppError &&
        [403, 409].includes(error.statusCode) &&
        a.steps.some((s) => isRelease(s.kind))
      ) {
        delete a.releaseGrant;
        transition(
          a,
          now,
          'paused',
          'GitHub access or a release target changed. Review the affected steps before resuming.',
        );
      } else retry(a, now);
    }
  }
  private async audit(owner: string, a: Assignment, now: number, lease: string) {
    const allowed = this.capabilities.enabled && !this.expired(a) && (await this.visible(owner, a));
    if (a.auditEnabled) {
      if (allowed) await sampleOutcome(owner, a, this.proof, now);
      else {
        delete a.nextCheckAt;
        delete a.auditEnabled;
        a.detail = 'Follow-up ended because access expired or changed.';
      }
      return this.save(owner, a, lease);
    }
    const result = allowed ? await inspectAppointment(owner, a, this.proof, now) : undefined;
    const previous = a.auditWarning;
    a.auditWarning = result?.message || undefined;
    a.nextCheckAt = result?.next ? time(result.next) : undefined;
    if (!a.nextCheckAt) a.detail = 'Follow-up checks finished. Review any remaining reminder in Tasks.';
    if (a.auditWarning && a.auditWarning !== previous)
      a.events.unshift({ at: time(now), message: a.auditWarning });
    await this.save(owner, a, lease);
  }
  private async tick(owner: string, id: string, revision: number) {
    const lease = randomUUID(),
      now = this.clock();
    if (!(await this.store.lock(owner, id, revision, lease, now))) return;
    // Long package graph reads can outlive a lease. Only the current holder can extend
    // a live lease. A failed heartbeat cannot revive an expired assignment or permit a write.
    const heartbeat = setInterval(() => {
      void this.store.renew?.(owner, id, revision, lease, this.clock()).catch(() => undefined);
    }, 40000);
    heartbeat.unref();
    try {
      await this.reconcileLocked(owner, id, revision, lease, now);
    } finally {
      clearInterval(heartbeat);
    }
  }
  private async reconcileLocked(owner: string, id: string, revision: number, lease: string, now: number) {
    const a = await this.store.load(owner, id);
    if (!a || a.revision !== revision) return;
    if (a.status === 'completed') return this.audit(owner, a, now, lease);
    if (terminal(a)) return;
    if (this.expired(a))
      transition(
        a,
        now,
        'expired',
        'Authorization expired. Check any previously dispatched work at its destination.',
      );
    else if (!allowed(this.capabilities, a.permission) || !(await this.proof.valid(owner, a)))
      transition(a, now, 'paused', 'Access changed. Review before resuming.');
    else await this.run(owner, a, now);
    if (a.status === 'paused' || this.controls.frozen()) {
      delete a.reminderGrant;
      delete a.releaseGrant;
    }
    await this.save(owner, a, lease);
    await this.continueGranted(owner, a);
  }
  async sweep(signal?: AbortSignal) {
    const rows = await this.store.due(this.clock());
    let failed = 0;
    let index = 0;
    const drain = async () => {
      while (!signal?.aborted && index < rows.length) {
        const { userId, id, revision } = rows[index++];
        await this.tick(userId, id, revision).catch(() => {
          failed++;
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, drain));
    await this.delivery.drain(signal);
    if (failed) throw new Error('One or more assignment checks failed.');
  }
  async contextRevision(owner: string) {
    const settings = await this.settings(owner);
    if (!settings.context) throw unavailable();
    return settings.policyRevision;
  }
  private async handoffDigest(owner: string, code: string) {
    return digest(String(await this.contextRevision(owner)) + ':' + code);
  }
  async share(owner: string, id: string) {
    if (!this.capabilities.context) throw unavailable();
    await this.read(owner, id);
    const code = randomBytes(6).toString('hex').toUpperCase(),
      expires = this.clock() + 60000;
    await this.store.share(owner, id, await this.handoffDigest(owner, code), expires);
    return { code, expiresAt: time(expires) };
  }
  async revoke(owner: string, code: string) {
    return {
      revoked: Boolean(await this.store.consume(owner, await this.handoffDigest(owner, code), this.clock())),
    };
  }
  async claim(owner: string, code: string) {
    if (!this.capabilities.context) throw unavailable();
    const id = await this.store.consume(owner, await this.handoffDigest(owner, code), this.clock());
    if (!id) throw unavailable();
    return this.get(owner, id);
  }
}
