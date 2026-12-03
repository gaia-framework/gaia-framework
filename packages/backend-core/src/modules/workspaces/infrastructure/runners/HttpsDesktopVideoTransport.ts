import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { RedisClientManager, RedisConnection } from '../../../../shared/cache/redis/RedisClientManager.js';
import type { DesktopVideoBinding, DesktopVideoChannel, DesktopVideoTransport } from '../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

/** Serialize changes to the same Redis subscription. Other exact channels can register concurrently. */
class DesktopRedisSubscriber {
  readonly client: RedisConnection;
  readonly ready: Promise<unknown>;
  readonly lifetime = new AbortController();
  private readonly pending = new Map<string, Promise<void>>();
  listeners = 0;

  constructor(manager: RedisClientManager) {
    this.client = manager.getClient().duplicate();
    this.client.on('error', () => { });
    this.ready = this.client.connect();
  }

  change(channel: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.pending.get(channel) ?? Promise.resolve();
    const result = previous.then(operation);
    const settled = result.catch(() => { });
    this.pending.set(channel, settled);
    void settled.then(() => {
      if (this.pending.get(channel) === settled) this.pending.delete(channel);
    });

    return result;
  }

  close(): void {
    this.lifetime.abort();
    if (this.client.isOpen) this.client.destroy();
  }
}

/** The existing runner and viewer ingress can terminate on different GAIA instances. Pub/Sub has no replay. */
export class HttpsDesktopVideoTransport implements DesktopVideoTransport {
  private readonly local = new EventEmitter();
  private readonly runnerSlots = { used: 0, limit: 256 * 6 };
  private readonly viewerSlots = { used: 0, limit: 256 };
  private subscriber?: DesktopRedisSubscriber;

  constructor(private readonly redis?: RedisClientManager, private readonly provider: 'https' | 'livekit' = 'https',
    private readonly profileIds?: readonly string[]) { }

  providerForProfile(profileId: string): 'https' | 'livekit' {
    return this.profileIds && !this.profileIds.includes(profileId) ? 'https' : this.provider;
  }

  private channel(binding: DesktopVideoBinding, kind: string): string {
    const hash = createHash('sha256').update(JSON.stringify([binding.userId, binding.parentRunId,
    binding.workspaceId, binding.generation])).digest('hex');
    return 'gaia:workspace-video:v1:' + hash + (binding.frameRate && binding.frameRate !== 12 ? ':' + binding.frameRate + ':' : ':') + (binding.localCursor ? 'local:' : '') + kind;
  }

  async publish(binding: DesktopVideoBinding, kind: DesktopVideoChannel, message: string): Promise<void> {
    const channel = this.channel(binding, kind);
    if (this.redis) {
      const client = this.redis.getClient();
      if (!client.isReady) throw new Error('Desktop routing unavailable');
      await client.publish(channel, message);
    } else this.local.emit(channel, message);
  }

  async subscribe(binding: DesktopVideoBinding, kind: DesktopVideoChannel, receive: (message: string) => void, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const slots = kind === 'demand' || kind === 'livekit-demand' ? this.runnerSlots : this.viewerSlots;
    if (slots.used >= slots.limit) throw new Error('Desktop subscription capacity reached');
    const channel = this.channel(binding, kind);
    const subscriber = this.redis && (this.subscriber ??= new DesktopRedisSubscriber(this.redis));
    slots.used++;
    let released = false;
    const deliver = (message: string | Buffer) => {
      if (!released && !signal.aborted && typeof message === 'string') receive(message);
    };
    if (!subscriber) {
      this.local.on(channel, deliver);
      signal.addEventListener('abort', () => {
        this.local.off(channel, deliver);
        slots.used--;
      }, { once: true });
      return;
    }

    subscriber.listeners++;
    const subscribed = subscriber.change(channel, async () => {
      await subscriber.ready;
      signal.throwIfAborted();
      // node-redis reference-counts distinct listener functions per exact channel
      // and resubscribes those still registered after standalone/cluster reconnects.
      await subscriber.client.subscribe(channel, deliver);
    });
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', release);
      if (--subscriber.listeners === 0) {
        this.subscriber = undefined;
        subscriber.close();
      }
      // An aborted registration stops delivering synchronously. Keep its capacity
      // until Redis confirms removal, so an outage cannot grow a queue of retired listeners.
      void this.removeRedisListener(subscriber, channel, deliver, subscribed).finally(() => { slots.used--; });
    };
    signal.addEventListener('abort', release, { once: true });
    try { await waitForSharedPromise(subscribed, signal); }
    catch (error) {
      release();
      throw error;
    }
  }

  private async removeRedisListener(subscriber: DesktopRedisSubscriber, channel: string, listener: (value: string | Buffer) => void,
    subscribed: Promise<void>): Promise<void> {
    const { signal } = subscriber.lifetime;
    if (signal.aborted || !await subscribed.then(() => true, () => false)) return;
    while (!signal.aborted) {
      try {
        await subscriber.change(channel, async () => {
          if (!signal.aborted) await subscriber.client.unsubscribe(channel, listener);
        });
        return;
      } catch {
        await delay(1000, undefined, { signal, ref: false }).catch(() => { });
      }
    }
  }
}
