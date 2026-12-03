export interface VoiceRecoveryHost {
  /** A read through the normal authenticated transport refreshes an expired browser session. */
  prepare(sessionId: string | undefined, signal: AbortSignal): Promise<void | { retryAfterMs: number }>;
  connect(sessionId?: string): void;
  disconnect(): void;
  recovering(): void;
  failed(message: string): void;
}

/** Finite replacement sessions. No audio, commands, or external actions are retried here. */
export class VoiceConnectionRecovery {
  private active = false;
  private generation = 0;
  private attempts = 0;
  private sessionId?: string;
  private readyAt?: number;
  private retry?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private preparation?: AbortController;

  constructor(
    private readonly host: VoiceRecoveryHost,
    private readonly options: {
      delaysMs?: number[];
      startupMs?: number;
      healthyMs?: number;
    } = {}
  ) {}

  begin(): void {
    this.stop();
    this.active = true;
    this.attempts = 0;
    this.sessionId = undefined;
    this.connect();
  }

  ready(sessionId: string): void {
    if (!this.active)
      return;

    clearTimeout(this.deadline);
    this.deadline = undefined;
    this.sessionId = sessionId;
    this.readyAt = performance.now();
  }

  /** Remember authorized admission without claiming that media/provider startup has completed. */
  admitted(sessionId: string): void {
    if (this.active)
      this.sessionId = sessionId;
  }

  /** Allow in-place media recovery, but never extend an existing startup/recovery deadline. */
  reconnecting(): void {
    if (!this.active || this.retry || this.preparation)
      return;

    this.host.recovering();

    if (!this.deadline)
      this.deadline = setTimeout(() => this.lost(), this.options.startupMs ?? 25_000);
  }

  lost(): void {
    if (!this.active || this.retry || this.preparation)
      return;

    clearTimeout(this.deadline);
    this.deadline = undefined;

    if (this.readyAt !== undefined && performance.now() - this.readyAt >= (this.options.healthyMs ?? 60_000))
      this.attempts = 0;

    this.readyAt = undefined;
    this.host.disconnect();
    const delay = (this.options.delaysMs ?? [500, 1500, 5000, 25_000])[this.attempts++];

    if (delay === undefined) {
      this.fail('The call could not reconnect. Your saved conversation and accepted tasks remain available.');

      return;
    }

    this.host.recovering();
    const generation = this.generation;
    this.retry = setTimeout(() => {
      this.retry = undefined;

      if (generation === this.generation && this.active)
        void this.replace(generation);
    }, delay);
  }

  fail(message: string): void {
    this.stop();
    this.host.disconnect();
    this.host.failed(message);
  }

  stop(): void {
    this.active = false;
    this.generation++;
    this.readyAt = undefined;
    clearTimeout(this.retry);
    clearTimeout(this.deadline);
    this.deadline = undefined;
    this.retry = undefined;
    this.preparation?.abort();
    this.preparation = undefined;
  }

  private connect(): void {
    this.deadline = setTimeout(() => this.lost(), this.options.startupMs ?? 25_000);

    try {
      this.host.connect(this.sessionId);
    }
    catch {
      this.lost();
    }
  }

  private async replace(generation: number): Promise<void> {
    const controller = new AbortController();
    this.preparation = controller;
    let timeout: ReturnType<typeof setTimeout>;
    const expired = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error('Voice authorization timed out'));
      }, this.options.startupMs ?? 25_000);
    });

    try {
      await Promise.race([this.prepare(controller.signal), expired]);

      if (this.active && generation === this.generation && !controller.signal.aborted) {
        this.preparation = undefined;
        this.connect();
      }
    } catch (error) {
      if (!this.active || generation !== this.generation)
        return;

      this.preparation = undefined;
      const status = (error as { status?: number })?.status;

      if (status === 401 || status === 403 || status === 404 || status === 410)
        this.fail('The call is no longer authorized or available.');
      else
        this.lost();
    } finally {
      clearTimeout(timeout!);

      if (this.preparation === controller)
        this.preparation = undefined;
    }
  }

  private async prepare(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const pending = await this.host.prepare(this.sessionId, signal);
      signal.throwIfAborted();

      if (!pending)
        return;
      if (!Number.isFinite(pending.retryAfterMs) || pending.retryAfterMs <= 0)
        throw new Error('Invalid voice recovery delay');

      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };

        const timer = setTimeout(() => {
          signal.removeEventListener('abort', abort);
          resolve();
        }, pending.retryAfterMs);
        signal.addEventListener('abort', abort, { once: true });
      });
    }

    signal.throwIfAborted();
  }
}
