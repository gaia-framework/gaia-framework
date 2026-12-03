import type { MachineOperationObservation } from '../../../domain/models/machines/WorkspaceMachineOperation.js';

export interface MachineInvocationReplies {
  resolve(invocationId: string, observation: MachineOperationObservation, connectionId?: string): void;
  reject(invocationId: string, connectionId?: string): void;
}
export interface MachineInvocationIdentity { readonly id: string; readonly requestDigest: string; readonly binding: { readonly machineId: string } }
interface Waiter { invocationId: string; connectionId?: string; machineId: string; operationId: string; digest: string; timer: ReturnType<typeof setTimeout> }

/** Delivery IDs are transient; accepted lifecycle IDs survive retries and process replacement. */
export class MachineInvocationWaiters {
  private readonly waiting = new Map<string, Waiter>();

  constructor(private readonly replies: MachineInvocationReplies, private readonly timeoutMs = 120_000, private readonly maximum = 1024) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || !Number.isSafeInteger(maximum) || maximum < 1) throw new Error('Invalid machine delivery bounds');
  }

  add(invocationId: string, operation: MachineInvocationIdentity, connectionId?: string): void {
    const key = waiterKey(invocationId, connectionId), previous = this.waiting.get(key);
    if (previous && (previous.machineId !== operation.binding.machineId || previous.operationId !== operation.id
      || previous.digest !== operation.requestDigest)) throw new Error('Machine delivery identity conflict');
    if (!previous && this.waiting.size >= this.maximum) throw new Error('Machine delivery capacity unavailable');
    if (previous) return; // Same accepted reference retains its original deadline across redelivery.
    const waiter: Waiter = {
      invocationId, ...(connectionId ? { connectionId } : {}), machineId: operation.binding.machineId, operationId: operation.id, digest: operation.requestDigest,
      timer: setTimeout(() => { if (this.waiting.get(key) === waiter) this.reject(invocationId, connectionId); }, this.timeoutMs)
    };
    waiter.timer.unref();
    this.waiting.set(key, waiter);
  }

  resolve(machineId: string, observation: MachineOperationObservation, actualConnectionId?: string): void {
    for (const [key, waiter] of this.waiting) {
      if (waiter.machineId !== machineId || waiter.operationId !== observation.operationId || waiter.digest !== observation.requestDigest) continue;
      if (waiter.connectionId && waiter.connectionId !== actualConnectionId) continue;
      clearTimeout(waiter.timer);
      this.waiting.delete(key);
      if (waiter.connectionId) this.replies.resolve(waiter.invocationId, observation, waiter.connectionId);
      else this.replies.resolve(waiter.invocationId, observation);
    }
  }

  pendingLegacy(machineId: string): Array<{ invocationId: string; operationId: string }> {
    return [...this.waiting.values()].filter(waiter => waiter.machineId === machineId && waiter.connectionId === undefined)
      .map(waiter => ({ invocationId: waiter.invocationId, operationId: waiter.operationId }));
  }

  reject(invocationId: string, connectionId?: string): void {
    const key = waiterKey(invocationId, connectionId), waiter = this.waiting.get(key);
    if (waiter) clearTimeout(waiter.timer);
    this.waiting.delete(key);
    if (connectionId) this.replies.reject(invocationId, connectionId); else this.replies.reject(invocationId);
  }

  stop(): void { for (const waiter of this.waiting.values()) this.reject(waiter.invocationId, waiter.connectionId); }
}

function waiterKey(invocationId: string, connectionId?: string): string { return connectionId ? `${invocationId}:${connectionId}` : invocationId; }
