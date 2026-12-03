import { injectable } from "inversify";

@injectable()
export class ToolInvocationCoordinator {
  private readonly pending = new Map<string, {
    resolve: (v: any) => void;
    reject: (e: Error) => void;
    timeout: NodeJS.Timeout;
    abortSignal?: AbortSignal;
    abort?: () => void;
  }>();

  /** called by LocalAgentToolService */
  waitFor<T = any>(id: string, ms = 15_000, responseScope = 'default', abortSignal?: AbortSignal): Promise<T> {
    const pendingId = this.toPendingId(responseScope, id);
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        const pending = this.pending.get(pendingId);
        if (pending?.abort && pending.abortSignal) pending.abortSignal.removeEventListener('abort', pending.abort);
      };
      const timeout = setTimeout(() => {
        cleanup();
        this.pending.delete(pendingId);
        reject(new Error("agent timed‑out"));
      }, ms);
      const abort = () => {
        clearTimeout(timeout);
        cleanup();
        this.pending.delete(pendingId);
        reject(abortSignal?.reason instanceof Error ? abortSignal.reason : new Error('Invocation cancelled'));
      };
      this.pending.set(pendingId, { resolve, reject, timeout, abortSignal, abort });
      if (abortSignal?.aborted) abort();
      else abortSignal?.addEventListener('abort', abort, { once: true });
    });
  }

  isPending(id: string, responseScope: string): boolean {
    return this.pending.has(this.toPendingId(responseScope, id));
  }

  /** called by the WebSocket inbound handler */
  settle(id: string, ok: boolean, payload: any, responseScope = 'default', machineConnectionId?: string) {
    // Machine replies carry the server-captured physical identity; ordinary and GUI scopes remain unchanged.
    if (machineConnectionId !== undefined) {
      if (responseScope !== 'workspace-machine' || !machineConnectionId || machineConnectionId.length > 200) return;
      responseScope = `${responseScope}:${machineConnectionId}`;
    }
    const pendingId = this.toPendingId(responseScope, id);
    const p = this.pending.get(pendingId);
    if (!p) return;
    clearTimeout(p.timeout);
    if (p.abort && p.abortSignal) p.abortSignal.removeEventListener('abort', p.abort);
    this.pending.delete(pendingId);
    if (ok) {
      p.resolve(payload);
    } else {
      p.reject(payload instanceof Error ? payload : new Error(String(payload)));
    }
  }

  private toPendingId(responseScope: string, id: string): string {
    return `${responseScope}:${id}`;
  }
}
