import type WebSocket from 'ws';
import type { DesktopVideoBinding, DesktopVideoTransport } from '../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';

export class DesktopVideoPublisher {
  private readonly lifetime = new AbortController();
  private until = 0;
  private verifying = false;
  private pendingFrames = 0;
  private budgetAt = 0;
  private bytes = 0;
  private frames = 0;

  constructor(private readonly bus: DesktopVideoTransport, private readonly binding: DesktopVideoBinding,
    private readonly ws: WebSocket, private readonly connectionId: string, private readonly verify: () => Promise<void>,
    private readonly assertCurrent: () => void) {
    ws.once('close', () => this.lifetime.abort());
  }

  async listen(reportLegacyCursor = false): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    const attempt = new AbortController();
    const signal = AbortSignal.any([this.lifetime.signal, attempt.signal]);
    try {
      if (reportLegacyCursor) {
        const binding = { ...this.binding, localCursor: true };
        await this.bus.subscribe(binding, 'demand', () => {
          void this.bus.publish(binding, 'frame', 'local-cursor-unavailable').catch(() => { });
        }, signal);
      }
      await this.bus.subscribe(this.binding, 'demand', raw => this.demand(raw), signal);
      // Wake authorized subscribers immediately when a renewed runner reconnects.
      void this.bus.publish(this.binding, 'frame', 'ready').catch(() => { });
    } catch {
      attempt.abort();
      if (!this.lifetime.signal.aborted) setTimeout(() => void this.listen(reportLegacyCursor), 3000).unref();
    }
  }

  private demand(raw: string): void {
    const deadline = Number(raw), now = Date.now();
    if (!Number.isSafeInteger(deadline) || deadline <= now || deadline > now + 3500 || this.verifying || this.until > now + 1700) return;
    this.verifying = true;
    void this.verify().then(() => {
      this.assertCurrent();
      if (this.lifetime.signal.aborted || deadline <= Date.now()) return;
      this.until = deadline;
      this.ws.send(JSON.stringify({ type: 'workspace.video.demand', connectionId: this.connectionId, ...(this.binding.localCursor && { localCursor: true }), ...(this.binding.frameRate && this.binding.frameRate !== 12 ? { frameRate: this.binding.frameRate } : {}) }));
    }).catch(() => { this.until = 0; }).finally(() => { this.verifying = false; });
  }

  frame(frame: Buffer): void {
    const now = Date.now();
    if (this.lifetime.signal.aborted || this.until <= now) return;
    this.assertCurrent();
    if (frame.length < 15 || frame.length > 262156 || frame.readUInt32LE(0) !== frame.length - 12) throw new Error('Invalid video frame');
    if (now - this.budgetAt >= 1000) {
      this.budgetAt = now;
      this.bytes = 0;
      this.frames = 0;
    }
    this.bytes += frame.length;
    if (++this.frames > (this.binding.frameRate === 60 ? 84 : 48) || this.bytes > 2_097_152) throw new Error('Desktop video rate exceeded');
    // Network delivery can bunch several frames into one event-loop turn. Bound the Redis pipeline
    // while allowing those frames through in order. Viewers resynchronize at the next keyframe after a drop.
    if (this.pendingFrames >= 6) return;
    this.pendingFrames++;
    // Include time of admission so delayed Pub/Sub delivery cannot extend a viewer lease.
    void this.bus.publish(this.binding, 'frame', now + '.' + frame.toString('base64'))
      .catch(() => { this.until = 0; }).finally(() => { this.pendingFrames--; });
  }
}
