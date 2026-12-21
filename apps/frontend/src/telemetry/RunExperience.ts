import type { RunExperience as Batch, RunExperienceStage as Stage, RunsClient } from '@gaia-framework/browser-sdk';

type Transport = Pick<RunsClient, 'recordRunExperience' | 'getRunExperienceConfig'>;
type Marker = {
  start: number;
  pending: Set<Stage>;
  approvalId?: string;
  resultMessageId?: string;
};

/** All timing boundaries are local. Identifiers never leave the client. */
export class RunExperience {
  private readonly pending = new Map<string, Marker>();
  private readonly approvals = new Set<string>();
  private readonly samples: Batch['samples'] = [];
  private rate = 0;
  private visibleSince = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private scope?: AbortController;

  constructor(private readonly transport: Transport) {}

  connect() {
    const scope = new AbortController();
    this.scope = scope;
    this.visibleSince = performance.now();
    void this.load(scope.signal);

    const visibilityChanged = () => {
      if (document.hidden) this.pending.clear();
      else this.visibleSince = performance.now();
    };
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      scope.abort();
      document.removeEventListener('visibilitychange', visibilityChanged);
      if (scope !== this.scope) return;

      clearTimeout(this.timer);
      this.timer = undefined;
      this.pending.clear();
      this.approvals.clear();
      this.samples.length = 0;
      this.rate = 0;
    };
  }

  private async load(signal: AbortSignal) {
    try {
      const config = await this.transport.getRunExperienceConfig({ signal });
      const rate = config.sampleRate;
      if (!signal.aborted && Number.isFinite(rate) && rate >= 0 && rate <= 1) this.rate = rate;
    } catch { /* Optional on older deployments. */ }
  }

  get enabled() {
    return this.rate > 0;
  }

  tracking(key: string): boolean {
    return this.pending.has(key);
  }

  forget(key: string) {
    this.pending.delete(key);
  }

  decision(runId: string, approvalId: string) {
    const key = 'resume:' + runId;
    this.forget(key);
    const marker = this.start(key, ['approval_resume']);
    if (marker) marker.approvalId = approvalId;

    return () => {
      if (this.pending.get(key) === marker) this.forget(key);
    };
  }

  resumed(runId: string, nextApprovalId?: string) {
    const key = 'resume:' + runId;
    if (nextApprovalId && this.pending.get(key)?.approvalId === nextApprovalId) return;

    this.finish(key, 'approval_resume');
  }

  completed(runId: string, resultMessageId?: string | null) {
    this.resumed(runId);
    const marker = this.pending.get(runId);
    if (marker && resultMessageId) marker.resultMessageId = resultMessageId;
  }

  isResult(runId: string, messageId: string) {
    return this.pending.get(runId)?.resultMessageId === messageId;
  }

  approvalReceived(requestId: string, runId?: string) {
    if (runId) this.resumed(runId, requestId);

    // Recovery and the live stream can both surface the same pending approval.
    if (!this.enabled || document.hidden || this.approvals.has(requestId)) return;

    if (this.approvals.size >= 128) this.approvals.delete(this.approvals.values().next().value!);
    this.approvals.add(requestId);
    this.start('approval:' + requestId, ['approval_visible']);
  }

  start(key: string, stages: Stage[], start = performance.now()) {
    // A Run ID can arrive after a tab switch or a new sign-in, well after the caller pressed Send.
    if (!this.rate || document.hidden || start < this.visibleSince) return;
    if (this.pending.has(key) || Math.random() >= this.rate) return;
    if (this.pending.size >= 64) this.pending.delete(this.pending.keys().next().value!);
    const marker: Marker = { start, pending: new Set(stages) };
    this.pending.set(key, marker);

    return marker;
  }

  finish(key: string, stage: Stage) {
    const marker = this.pending.get(key);
    if (!marker?.pending.delete(stage)) return;
    if (!marker.pending.size || stage === 'final_render') this.pending.delete(key);

    const durationMs = Math.round(performance.now() - marker.start);
    if (durationMs < 0 || durationMs > 3_600_000 || document.hidden || this.samples.length >= 24) return;

    this.samples.push({ stage, durationMs });
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const batch = { platform: 'web' as const, samples: this.samples.splice(0) };
      void this.send(batch, this.scope?.signal);
    }, 1500);
  }

  private async send(batch: Batch, signal?: AbortSignal) {
    try {
      await this.transport.recordRunExperience(batch, { signal });
    } catch { /* Do not retry or affect chat when telemetry fails. */ }
  }

  visible(element: HTMLElement, key: string, stage: Stage) {
    const marker = this.pending.get(key);
    if (!marker?.pending.has(stage) || document.hidden || typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      if (this.pending.get(key) !== marker || !element.isConnected || document.hidden) return;
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height && rect.top < window.innerHeight && rect.bottom > 0
        && rect.left < window.innerWidth && rect.right > 0) this.finish(key, stage);
    });
  }
}
