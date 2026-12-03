import type WebSocket from 'ws';
import { z } from 'zod';
import type { DesktopVideoBinding, DesktopVideoTransport } from '../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';

const sessionId = z.uuid();
const message = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('stop'), sessionId }),
  z.strictObject({ type: z.literal('demand'), sessionId, subscriberIdentity: z.uuid(),
    expiresAt: z.number().int().positive(), url: z.string().max(512).startsWith('wss://'),
    publisherToken: z.string().min(1).max(8192) }),
]);

/** Only a verified, currently bound runner receives the short-lived publisher grant. */
export class LiveKitDesktopDemand {
  private readonly lifetime = new AbortController();
  private readonly pending = new Map<string, symbol>();

  constructor(private readonly bus: DesktopVideoTransport, private readonly binding: DesktopVideoBinding,
    private readonly ws: WebSocket, private readonly connectionId: string, private readonly verify: () => Promise<void>,
    private readonly assertCurrent: () => void) {
    ws.once('close', () => this.lifetime.abort());
  }

  async listen(): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    const attempt = new AbortController();
    try {
      await this.bus.subscribe(this.binding, 'livekit-demand', raw => { void this.forward(raw).catch(() => {}); },
        AbortSignal.any([this.lifetime.signal, attempt.signal]));
    } catch {
      attempt.abort();
      if (!this.lifetime.signal.aborted) setTimeout(() => void this.listen(), 1000).unref();
    }
  }

  private async forward(raw: string): Promise<void> {
    if (raw.length > 10000 || this.lifetime.signal.aborted) return;
    const result = message.safeParse(JSON.parse(raw));
    if (!result.success) return;
    const command = result.data;
    const { sessionId } = command;
    const scope = { workspaceId: this.binding.workspaceId, generation: this.binding.generation, connectionId: this.connectionId, sessionId };
    if (command.type === 'stop') {
      this.pending.delete(sessionId);
      this.assertCurrent();
      this.ws.send(JSON.stringify({ type: 'workspace.video.livekit.stop', ...scope }));
      return;
    }
    const now = Date.now();
    if (command.expiresAt <= now || command.expiresAt > now + 3500 || this.pending.has(sessionId) || this.pending.size >= 4) return;
    const attempt = Symbol();
    this.pending.set(sessionId, attempt);
    try {
      await this.verify();
      this.assertCurrent();
      if (this.lifetime.signal.aborted || this.pending.get(sessionId) !== attempt || command.expiresAt <= Date.now()) return;
      this.ws.send(JSON.stringify({ ...command, type: 'workspace.video.livekit.demand', ...scope,
        frameRate: this.binding.frameRate ?? 12, localCursor: !!this.binding.localCursor }));
      await this.bus.publish(this.binding, 'livekit-ready', sessionId);
    } finally { if (this.pending.get(sessionId) === attempt) this.pending.delete(sessionId); }
  }
}
