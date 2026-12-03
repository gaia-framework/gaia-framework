type Point = { x: number; y: number };
export type DesktopPointerSample = Point & { sequence: number; release: boolean; buttonEdges?: Point[] };

// Keep every button transition, but only the newest motion. Sending an immutable
// prefix lets the guest reject mismatches and consume each edge once across retries.
export class OrderedDesktopPointer {
  readonly id = crypto.randomUUID();
  readonly edges: Point[] = [];
  private sequence = 0;
  private inFlight = 0;
  private sentEdges = 0;
  private stopped = false;
  private started = false;
  private closing = false;
  private closeSent = false;
  private timer?: ReturnType<typeof setTimeout>;
  private scheduledAt = Infinity;
  private retryDelayMs = 0;
  private idle?: ReturnType<typeof setTimeout>;
  private expires = 0;
  private renewHover?: ReturnType<typeof setTimeout>;
  private point: Point;

  constructor(first: Point, private readonly send: (id: string, sample: DesktopPointerSample) => Promise<boolean>, pressed = true) {
    this.point = first;
    if (pressed) this.edges.push(first);
    else this.armHoverIdle();
  }

  get lastPosition(): Point {
    return this.point;
  }

  append(point: Point, down: boolean): boolean {
    if (this.closing || this.stopped || this.edges.length >= 16 || (this.edges.length % 2 === 0) !== down) return false;
    this.edges.push(point);
    this.point = point;
    this.retryDelayMs = 0;
    clearTimeout(this.idle);
    if (!down) this.idle = setTimeout(() => this.finish(), 280);
    this.schedule(down ? 8 : 0);

    return true;
  }

  private armHoverIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.finish(), 1800);
  }

  move(point: Point): boolean {
    if (this.closing || this.stopped) return false;
    if (this.edges.length === 0) this.armHoverIdle();
    if (this.retryDelayMs && point.x === this.point.x && point.y === this.point.y) return true;
    this.point = point;
    this.retryDelayMs = 0;
    this.schedule(12);

    return true;
  }

  start() {
    this.started = true;
    this.expires = performance.now() + 13_000;
    // Its release can already be final if a previous input held up admission.
    this.schedule(this.closing ? 0 : 350);
    if (!this.edges.length) this.renewHover = setTimeout(() => { if (!this.edges.length) this.finish(); }, 9500);
  }

  finish() {
    if (this.closing || this.stopped) return;
    // Release a captured button on blur, pointer cancellation or a change of authority.
    if (this.edges.length % 2) this.edges.push(this.point);
    this.closing = true;
    this.retryDelayMs = 0;
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.idle);
    clearTimeout(this.renewHover);
  }

  private schedule(ms: number) {
    // The socket accepts four outstanding requests, including the original gesture.
    // Reserve the last slot for a new button edge or a close that unblocks queued typing or scrolling.
    const urgent = this.edges.length > this.sentEdges || (this.closing && !this.closeSent);
    const limit = urgent ? 3 : 2;
    if (!this.started || this.stopped || this.inFlight >= limit || performance.now() >= this.expires) return;
    const when = performance.now() + ms;
    if (this.scheduledAt <= when) return;
    this.scheduledAt = when;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.scheduledAt = Infinity;
      void this.flush();
    }, ms);
  }

  private async flush() {
    if (this.stopped || performance.now() >= this.expires) return;
    this.inFlight++;
    const size = this.edges.length, point = this.point, close = this.closing;
    this.sentEdges = size;
    this.closeSent = close;
    const sequence = ++this.sequence;
    let accepted = false;
    try {
      accepted = await this.send(this.id, { ...point, sequence, release: close, buttonEdges: this.edges.slice() });
    } catch {
      // Only the same active, bounded prefix can be offered again.
    }

    this.inFlight--;
    if (accepted && close) {
      this.stop();
      return;
    }
    if (sequence < this.sequence) {
      if (this.edges.length > this.sentEdges || (this.closing && !this.closeSent)) this.schedule(0);
      return;
    }
    if (size !== this.edges.length || point !== this.point || close !== this.closing) {
      this.schedule(5);
      return;
    }
    if (!accepted) {
      // Admission can reject immediately while the original drag is still pending. Back off
      // unchanged progress; a new motion, button edge or release can wake us sooner.
      this.retryDelayMs = Math.min(200, this.retryDelayMs * 2 || 5);
      this.schedule(this.retryDelayMs);
      return;
    }
    this.retryDelayMs = 0;
    this.schedule(size === 0 ? 450 : 200);
  }
}
