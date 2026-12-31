import { randomUUID } from 'node:crypto';
import { CodeError, field, requireCode, type Task } from '../domain/Session.js';
import { savedChecks, type ApprovedRoutine } from '../domain/Routine.js';
import { planWorkflow, stopWorkflow, workflowView, type Workflow } from '../domain/Workflow.js';

interface Store {
  read(owner: string): Workflow | undefined;
  prior(owner: string, request: string, fingerprint: string): Workflow | undefined;
  create(plan: Workflow, request: string, fingerprint: string): void;
  pending(): Workflow[];
  save(plan: Workflow): void;
  receipt(owner: string, operation: string): string | undefined;
  grant(owner: string, hash: string): { session: string; authority: string };
}

interface Services {
  latest(owner: string, id: string, revision: string): string | undefined;
  catalog(owner: string): ApprovedRoutine[];
  authority(owner: string, session: string): Promise<string>;
  read(owner: string, id: string): Task;
  hash(input: string): string;
  write(work: () => Promise<void>): Promise<void>;
  launch(owner: string, routine: ApprovedRoutine, operation: string): Promise<unknown>;
}

export class WorkflowRunner {
  private stopped = false;
  private scanning = false;

  constructor(
    private readonly store: Store,
    private readonly services: Services,
  ) {}

  private view(plan: Workflow) {
    const catalog = this.services.catalog(plan.owner);
    for (const step of plan.steps) {
      requireCode(
        catalog.some((r) => r.id === step.id && r.revision === step.revision),
        'Routine access changed',
        403,
      );
      // Cancellation stops the dispatcher. Resolve accepted tasks on read so
      // their links and actual outcomes survive cancellation between ticks.
      if (step.state === 'running') {
        this.reconcile(plan.owner, step, plan.state !== 'running');
      } else if (step.taskId) {
        this.services.read(plan.owner, step.taskId);
      }
    }
    return { workflow: workflowView(plan) };
  }

  request(
    owner: string,
    grant: string,
    input?: Record<string, unknown>,
  ): { workflow?: ReturnType<typeof workflowView> } {
    const current = this.store.read(owner);
    if (!input) {
      if (!current) return {};
      try {
        return this.view(current);
      } catch (error) {
        // A retired routine must not expose past runs or lock the user out of new plans.
        if (current.state !== 'running' && error instanceof CodeError && [403, 404].includes(error.status))
          return {};
        throw error;
      }
    }
    if (input.cancel !== undefined) {
      requireCode(input.cancel === current?.id, 'Refresh the current workflow', 409);
      if (current.state === 'running') {
        stopWorkflow(current, 'cancelled');
        this.store.save(current);
      }
      return this.view(current);
    }
    const request = field(input.requestId, 100);
    const steps = planWorkflow(input.steps, this.services.catalog(owner));
    const fingerprint = this.services.hash(
      JSON.stringify(steps.map(({ id, revision, after }) => [id, revision, after])),
    );
    const prior = this.store.prior(owner, request, fingerprint);
    if (prior) return this.view(prior);
    const plan: Workflow = {
      id: randomUUID(),
      owner,
      grant,
      steps,
      state: 'running',
      expires: Date.now() + 3600000,
    };
    this.store.create(plan, request, fingerprint);
    return this.view(plan);
  }

  private reconcile(owner: string, step: Workflow['steps'][number], blockMissing: boolean) {
    const taskId = step.taskId ?? this.store.receipt(owner, step.operation);
    if (!taskId) {
      if (blockMissing) step.state = 'blocked';
      return;
    }
    step.taskId = taskId;
    const task = this.services.read(owner, taskId);
    requireCode(task.routine?.id === step.id && task.routine.revision === step.revision, 'Task changed', 409);
    if (step.passedVersion !== undefined && task.version !== step.passedVersion) {
      step.state = 'blocked';
    } else if (['running', 'stopping', 'queued'].includes(task.state)) {
      step.state = 'running';
    } else if (savedChecks(task) === 'passed') {
      step.state = 'passed';
      step.passedVersion = task.version;
    } else {
      step.state = savedChecks(task) === 'failed' ? 'failed' : 'blocked';
    }
  }

  private currentPrerequisite(plan: Workflow, routine: ApprovedRoutine) {
    if (!routine.requiresPassing) return true;
    const prerequisite = plan.steps.find((step) => step.id === routine.requiresPassing);
    return (
      !!prerequisite?.taskId &&
      this.services.latest(plan.owner, prerequisite.id, prerequisite.revision) === prerequisite.taskId
    );
  }

  private advance(plan: Workflow) {
    const catalog = this.services.catalog(plan.owner);
    let running = this.countRunning(plan, catalog);
    const launches: Promise<unknown>[] = [];
    // Steps are topologically ordered. Keep accepted tasks' actual results,
    // but never let them release more work through a stale prerequisite.
    const gates = new Map<string, Workflow['steps'][number]['state']>();
    for (const step of plan.steps) {
      const routine = catalog.find((r) => r.id === step.id)!;
      const dependencies = step.after.map((id) => gates.get(id));
      const ready = dependencies.every((status) => status === 'passed');
      const invalid = dependencies.some((status) => !status || status === 'blocked' || status === 'failed');
      if (invalid || (ready && !this.currentPrerequisite(plan, routine))) {
        gates.set(step.id, 'blocked');
        if (step.state === 'waiting') step.state = 'blocked';
        continue;
      }
      gates.set(step.id, step.state);
      if (!ready || step.state !== 'waiting' || running >= 2) continue;
      // Mark before submission. If acceptance is uncertain, the next scan can
      // recover a receipt. Absence of a receipt must never cause a resubmission.
      step.state = 'running';
      this.store.save(plan);
      running++;
      launches.push(this.services.launch(plan.owner, routine, step.operation));
    }
    if (plan.steps.every((s) => s.state !== 'running' && s.state !== 'waiting')) plan.state = 'complete';
    return launches;
  }

  private countRunning(plan: Workflow, catalog: ApprovedRoutine[]) {
    let running = 0;
    for (const step of plan.steps) {
      requireCode(
        catalog.some((r) => r.id === step.id && r.revision === step.revision),
        'Routine changed',
        409,
      );
      if (step.state !== 'running' && step.state !== 'passed') continue;
      this.reconcile(plan.owner, step, true);
      if (step.state === 'running') running++;
    }
    return running;
  }

  private async scan(snapshot: Workflow) {
    const { owner, id } = snapshot;
    try {
      const grant = this.store.grant(owner, snapshot.grant);
      const authority = await this.services.authority(owner, grant.session);
      if (this.stopped) return;
      requireCode(
        this.store.grant(owner, snapshot.grant).authority === authority && snapshot.expires > Date.now(),
        'Workflow approval is no longer valid',
        401,
      );
      const plan = this.store.read(owner);
      if (plan?.id !== id || plan.state !== 'running') return;
      const before = JSON.stringify(snapshot);
      const launches = this.advance(plan);
      if (JSON.stringify(plan) !== before) this.store.save(plan);
      await Promise.allSettled(launches);
    } catch (error) {
      const current = this.store.read(owner);
      if (current?.id === id && current.state === 'running') {
        stopWorkflow(current, 'blocked');
        this.store.save(current);
      }
      if (!(error instanceof CodeError)) console.warn('Code workflow paused after a host error');
    }
  }

  private needsScan(plan: Workflow) {
    if (plan.expires <= Date.now()) return true;
    try {
      this.store.grant(plan.owner, plan.grant);
      // Avoid marking the shared replica dirty to poll unchanged running tasks.
      const active = plan.steps.filter((step) => step.state === 'running');
      return (
        !active.length ||
        active.some(
          (step) =>
            !step.taskId ||
            !['running', 'stopping', 'queued'].includes(this.services.read(plan.owner, step.taskId).state),
        )
      );
    } catch {
      return true;
    }
  }

  async tick() {
    if (this.scanning || this.stopped) return;
    this.scanning = true;
    try {
      const pending = this.store.pending().filter((plan) => this.needsScan(plan));
      if (pending.length)
        await this.services.write(async () => {
          for (const plan of pending) {
            if (this.stopped) return;
            await this.scan(plan);
          }
        });
    } finally {
      this.scanning = false;
    }
  }

  start(server: { once(event: 'close', listener: () => void): unknown }) {
    const run = () => void this.tick().catch(() => console.warn('Code workflow scan unavailable'));
    const timer = setInterval(run, 3000);
    timer.unref();
    server.once('close', () => {
      this.stopped = true;
      clearInterval(timer);
    });
    run();
  }
}
