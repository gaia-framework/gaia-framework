import { AsyncLocalStorage } from 'node:async_hooks';

const observations = new WeakMap<NativeReadOnlySoftwareObservation, { owner: object; active: boolean }>();
const context = new AsyncLocalStorage<NativeReadOnlySoftwareObservation>();
const collecting = new WeakSet<object>();
const failed = new WeakSet<object>();

/** A read-only validation transaction, NOT immutable-file evidence or execution authority.
 * The fixed collector reads no code/template bytes from release trees and performs no effects.
 * Its DATA cannot escape before the same original full verifier succeeds again. */
export class NativeReadOnlySoftwareObservation {
  private constructor() {}

  static async collect<T>(owner: object, verify: () => Promise<void>,
    collect: (observation: NativeReadOnlySoftwareObservation) => Promise<T>): Promise<T> {
    this.assertOwner(owner);
    try {
      assertNoNativeReadOnlySoftwareObservation();
      if (collecting.has(owner)) throw new Error('Original read-only software observation already owns this loan');
    } catch (error) {
      failed.add(owner);
      throw error;
    }
    collecting.add(owner);
    try {
      await verify();
      this.assertOwner(owner);
      const observation = new NativeReadOnlySoftwareObservation();
      observations.set(observation, { owner, active: true });
      Object.freeze(observation);
      let result: T;
      try { result = await context.run(observation, () => collect(observation)); }
      finally { observations.get(observation)!.active = false; }
      // Revoke FIRST: no stale token is valid in this full boundary or after it.
      await verify();
      this.assertOwner(owner);
      return result;
    } catch (error) {
      failed.add(owner);
      throw error;
    }
    finally { collecting.delete(owner); }
  }

  static assertOwner(owner: object): void {
    if (failed.has(owner)) throw new Error('Original read-only software observation failed');
  }

  assert(owner: object): void {
    const current = observations.get(this);
    NativeReadOnlySoftwareObservation.assertOwner(owner);
    if (!current?.active || current.owner !== owner || context.getStore() !== this)
      throw new Error('Original read-only software observation is unavailable');
  }
}

/** Reject effects in THIS collector's async chain, including children retaining a revoked scope.
 * Independent operations keep their original admission, mutations and full verification. */
export function assertNoNativeReadOnlySoftwareObservation(): void {
  if (context.getStore() !== undefined) throw new Error('Native effect is unavailable during a read-only software observation');
}

export function assertNativeReadOnlySoftwareObservationActive(): void {
  const observation = context.getStore(), current = observation && observations.get(observation);
  if (!observation || !current) throw new Error('Original read-only software observation is unavailable');
  observation.assert(current.owner);
}
