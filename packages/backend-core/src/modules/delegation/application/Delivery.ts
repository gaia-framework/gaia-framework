import { randomUUID } from 'node:crypto';
import type { Assignment } from '../domain/Assignment.js';
import type { Delivery, Store } from './Ports.js';

type Check = (owner: string, a: Assignment) => Promise<boolean>;
type Publish = (owner: string, a: Assignment) => Promise<void>;

// A successful state transition must not become a failed client request
// because realtime transport is unavailable. A lease recovers even if the
// process exits between committing the transaction and calling changed().
export class DeliveryWorker {
  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly visible: Check,
    private readonly publish: Publish,
  ) {}

  async changed(userId: string, a: Assignment) {
    if (!this.store.outbox) return this.publish(userId, a).catch(() => undefined);
    await this.send({ userId, id: a.id, revision: a.revision }).catch(() => undefined);
  }

  private async send(row: Delivery) {
    const queue = this.store.outbox;
    const token = randomUUID();
    if (!queue || !(await queue.claim(row, token, this.clock()))) return;
    try {
      const a = await this.store.load(row.userId, row.id);
      if (a && a.revision === row.revision && (await this.visible(row.userId, a)))
        await this.publish(row.userId, a);
      await queue.delivered(row, token);
    } catch {
      await queue.retry(row, token, this.clock());
    }
  }

  async drain(signal?: AbortSignal) {
    if (!this.store.outbox || signal?.aborted) return;
    const batch = await this.store.outbox.due(this.clock());
    for (let i = 0; i < batch.length && !signal?.aborted; i += 4) {
      await Promise.all(batch.slice(i, i + 4).map((row) => this.send(row)));
    }
  }
}
