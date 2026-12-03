export interface WebSocketAuthorizationChallenge {
  connectionId: string;
  revision: number;
  expiresAt: number;
  challenge: string;
}

export interface WebSocketRenewalGrant {
  grant: string;
  expiresAt: number
}

export interface WebSocketRenewalOptions {
  exchange(challenge: string, signal: AbortSignal): Promise<WebSocketRenewalGrant>;
  send(message: string): void;
  failed(reason: 'expired' | 'unavailable'): void;
  commandId?: () => string;
  now?: () => number;
}

/** Connection-local renewal; grants live only until acknowledgment or disposal. */
export class WebSocketRenewalClient {
  private current?: WebSocketAuthorizationChallenge;
  private pending?: {
    id: string;
    grant: string;
    expiresAt: number;
    deliveries: number
  };
  private operation?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private request?: AbortController;
  private disposed = false;
  private failures = 0;

  constructor(private readonly options: WebSocketRenewalOptions) {}

  /** Consume only negotiated control messages; leave application events untouched. */
  consume(data: string): boolean {
    let event: Record<string, unknown>;

    try {
      event = JSON.parse(data);
    } catch {
      return false;
    }

    if (!event || !['connection.auth.challenge', 'connection.auth.renewed'].includes(String(event.type)))
      return false;
    if (this.disposed)
      return true;

    const value = readChallenge(event.payload);

    if (!value) {
      this.fail('unavailable');

      return true;
    }
    if (event.type === 'connection.auth.challenge') {
      if (!this.current)
        this.accept(value);
    } else if (this.pending?.id === event.id && this.current
      && value.connectionId === this.current.connectionId && value.revision === this.current.revision + 1
      && value.expiresAt > this.current.expiresAt) {
      this.pending = undefined;
      this.failures = 0;
      this.accept(value);
    }

    return true;
  }

  credentialsRefreshed(): void {
    if (this.current && !this.disposed && !this.pending)
      void this.renew();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    this.request?.abort();
    this.current = undefined;
    this.pending = undefined;
  }

  private accept(value: WebSocketAuthorizationChallenge): void {
    this.current = value;
    clearTimeout(this.deadline);
    const remaining = value.expiresAt - this.now();

    if (remaining <= 0) {
      this.fail('expired');

      return;
    }

    this.deadline = setTimeout(() => this.fail('expired'), remaining);
    this.schedule(Math.max(1_000, remaining - Math.min(60_000, remaining * 0.2)));
  }

  private renew(): Promise<void> {
    if (this.disposed || !this.current)
      return Promise.resolve();
    if (this.operation)
      return this.operation;

    this.operation = this.exchange().finally(() => {
      this.operation = undefined;
    });

    return this.operation;
  }

  private async exchange(): Promise<void> {
    const current = this.current!;
    const controller = new AbortController();
    this.request = controller;
    const timeout = setTimeout(() => controller.abort(), 10_000);

    try {
      const proof = await this.options.exchange(current.challenge, controller.signal);

      if (this.disposed || this.current !== current)
        return;
      if (!proof || typeof proof.grant !== 'string' || !proof.grant.length || proof.grant.length > 12_000
        || !Number.isFinite(proof.expiresAt) || proof.expiresAt <= this.now())
        throw new Error('Invalid renewal proof');

      this.pending = {
        id: (this.options.commandId ?? (() => crypto.randomUUID()))(),
        grant: proof.grant,
        expiresAt: proof.expiresAt,
        deliveries: 0
      };
      this.deliver();
    } catch {
      if (!this.disposed && this.current === current) {
        if (++this.failures >= 3)
          this.fail('unavailable');
        else
          this.schedule(2_000);
      }
    } finally {
      clearTimeout(timeout);

      if (this.request === controller)
        this.request = undefined;
    }
  }

  private deliver(): void {
    const pending = this.pending;

    if (!pending || this.disposed)
      return;

    if (pending.expiresAt <= this.now() || pending.deliveries >= 3) {
      this.fail('unavailable');

      return;
    }

    ++pending.deliveries;
    this.options.send(JSON.stringify({ type: 'connection.auth.renew', id: pending.id, payload: { grant: pending.grant } }));

    // An uncertain delivery retries the same command and grant, never new authority.
    if (this.pending === pending)
      this.schedule(3_000);
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.pending) {
        try {
          this.deliver();
        } catch {
          this.fail('unavailable');
        }
      } else
        void this.renew();
    }, delay);
  }

  private fail(reason: 'expired' | 'unavailable'): void {
    if (this.disposed)
      return;

    this.dispose();
    this.options.failed(reason);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

function readChallenge(value: unknown): WebSocketAuthorizationChallenge | undefined {
  if (!value || typeof value !== 'object')
    return undefined;

  const input = value as Record<string, unknown>;

  if (typeof input.connectionId !== 'string' || !input.connectionId.length || input.connectionId.length > 128
    || !Number.isSafeInteger(input.revision) || (input.revision as number) < 0
    || !Number.isSafeInteger(input.expiresAt) || (input.expiresAt as number) <= 0
    || typeof input.challenge !== 'string' || !input.challenge.length || input.challenge.length > 12_000)
    return undefined;

  return input as unknown as WebSocketAuthorizationChallenge;
}
