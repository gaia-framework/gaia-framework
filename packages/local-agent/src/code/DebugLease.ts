import { randomUUID } from 'node:crypto';
import {
  DebugSession,
  adapters,
  interactiveIdleSeconds,
  type DebugSource,
} from '@gaia-framework/action-executor-core/debug';
import { guard } from './Grant.js';

interface Lease {
  session: DebugSession;
  key: string;
  id: string;
  revision: string;
  sequence: number;
  timer: NodeJS.Timeout;
}

const leases = new Map<string, Lease>();

export async function debugLease(
  task: string,
  key: string,
  input: Record<string, unknown>,
  source: DebugSource,
  authorize: () => Promise<void>,
) {
  guard(typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) && !!input);
  let current = leases.get(task);
  if (!current && input.op === 'open') {
    guard(leases.size < 4 && adapters().length > 0);
    const session = new DebugSession({ interactive: true });
    const timer = setTimeout(() => {
      session.close();
      leases.delete(task);
    }, interactiveIdleSeconds * 1000);
    timer.unref();
    current = { key, session, id: randomUUID(), revision: source.revision, sequence: 0, timer };
    leases.set(task, current);
  }
  guard(current && current.key === key && (input.op === 'open' || input.id === current.id));
  const lease = current;
  const close = () => {
    if (leases.get(task) !== lease) return;
    clearTimeout(lease.timer);
    lease.session.close();
    leases.delete(task);
  };
  if (input.op === 'close') {
    close();
    return { closed: true };
  }
  guard(lease.revision === source.revision);
  if (input.op === 'debug') {
    guard(input.sequence === lease.sequence);
    lease.sequence++;
    await lease.session.request(source, input);
    await authorize().catch((error) => {
      close();
      throw error;
    });
  } else guard(input.op === 'read' || input.op === 'open');
  guard(leases.get(task) === lease);
  lease.timer.refresh();
  return {
    idleTimeoutSeconds: interactiveIdleSeconds,
    debugOnly: true,
    dap: true,
    adapters: adapters(),
    id: lease.id,
    sequence: lease.sequence,
    revision: lease.revision,
    output: 'Isolated Local Agent debugger',
    debug: lease.session.snapshot,
  };
}
