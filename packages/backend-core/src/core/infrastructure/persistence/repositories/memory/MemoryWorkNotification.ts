import type { Knex } from 'knex';

// Local notification is a latency optimization. Durable SQL work and polling recover missed signals across hosts.
const listeners = new WeakMap<Knex, Set<() => void>>();
export function subscribeMemoryWork(db: Knex, wake: () => void) {
  const callbacks = listeners.get(db) ?? new Set<() => void>();
  callbacks.add(wake);
  listeners.set(db, callbacks);
  return () => {
    callbacks.delete(wake);
    if (!callbacks.size) listeners.delete(db);
  };
}
export function announceMemoryWork(db: Knex) {
  for (const wake of listeners.get(db) ?? []) wake();
}
