import type { RunExperience as Batch, RunExperienceStage as Stage, RunsClient } from '@gaia-framework/browser-sdk';

type Transport = Pick<RunsClient, 'recordRunExperience' | 'getRunExperienceConfig'>;
type Marker = { start: number; pending: Set<Stage> };

/** All timing boundaries are local. Identifiers never leave the client. */
export class RunExperience {
  private readonly pending = new Map<string, Marker>();
  private readonly approvals = new Set<string>();
  private readonly samples: Batch['samples'] = [];
  private rate = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private scope?: AbortController;

  constructor(private readonly transport: Transport) {}

  connect() {
    const scope = new AbortController();
    this.scope = scope;
    void this.load(scope.signal);

    const hide = () => {
      if (document.hidden) this.pending.clear();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      scope.abort();
      document.removeEventListener('visibilitychange', hide);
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
      if (!signal.aborted && config.sampleRate >= 0 && config.sampleRate <= 1) this.rate = config.sampleRate;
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

  approvalReceived(requestId: string) {
    // Recovery and the live stream can both surface the same pending approval.
    if (!this.enabled || document.hidden || this.approvals.has(requestId)) return;

    if (this.approvals.size >= 128) this.approvals.delete(this.approvals.values().next().value!);
    this.approvals.add(requestId);
    this.start('approval:' + requestId, ['approval_visible']);
  }

  start(key: string, stages: Stage[], start = performance.now()) {
    if (!this.rate || document.hidden || this.pending.has(key) || Math.random() >= this.rate) return;
    if (this.pending.size >= 64) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(key, { start, pending: new Set(stages) });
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
