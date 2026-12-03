import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

type Phase = 'create' | 'start';
type Stage = 'actor-create' | 'actor-start' | 'created-inspect' | 'created-identity' | 'created-confinement'
  | 'pre-start-inspect' | 'start-permission' | 'started-identity' | 'retain-scope-directory'
  | 'retain-scope-events' | 'retain-scope-processes' | 'retain-scope-threads' | 'retained-scope-identity'
  | 'retained-scope-verification' | 'confinement' | 'docker-before-confinement' | 'docker-request'
  | 'docker-response' | 'docker-after-confinement' | 'inventory-before-confinement'
  | 'inventory-first-pass' | 'inventory-second-pass' | 'inventory-compare' | 'inventory-after-confinement'
  | 'inventory-recheck' | 'scope-inventory' | 'scope-parent' | 'scope-membership' | 'scope-host-config'
  | 'scope-state' | 'scope-directory' | 'scope-tasks' | 'scope-process-birth' | 'scope-final-membership'
  | 'scope-recheck' | 'scope-recheck-identity';
type Refusal = 'docker_status' | 'docker_body_limit' | 'docker_nonempty_body' | 'docker_response_decode'
  | 'docker_closure' | 'inventory_changed' | 'actor_identity' | 'actor_immutable' | 'actor_scope' | 'scope_policy' | 'scope_state'
  | 'scope_identity' | 'scope_membership' | 'scope_process_birth' | 'validation_refused';
const syscallCodes = new Set(['ENOENT', 'ESRCH', 'EACCES', 'EPERM', 'EOPNOTSUPP', 'EINVAL', 'EIO', 'EBADF', 'ETIMEDOUT']);
const causes = new WeakMap<object, { causeCode: Refusal; httpStatus?: number }>();
interface Observation { phase: Phase; role: 'workload' | 'supervisor'; deadline: number; start: number; stage: Stage;
  failure?: { stage: Stage; elapsedMs: number; cause: { causeCode: string; httpStatus?: number } }; }
const context = new AsyncLocalStorage<Observation>();

/** Fixed nonsecret diagnostic DATA only. Never retain payloads, paths, IDs, messages or stacks. */
export function nativeWriterRefusal(causeCode: Refusal, httpStatus?: number): Error {
  const error = new Error('Native capacity confinement is unavailable');
  causes.set(error, { causeCode, ...(typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}) });
  return error;
}

export function tagNativeWriterCause(error: unknown, causeCode: Refusal): unknown {
  if (error !== null && typeof error === 'object') causes.set(error, { causeCode });
  return error;
}

export function markNativeWriterStage(stage: Stage): void {
  const current = context.getStore();
  if (current) current.stage = stage;
}

/** Inner boundaries keep the FIRST actual failed stage even as outer finally/closure checks settle. */
export async function atNativeWriterStage<T>(stage: Stage, run: () => Promise<T>): Promise<T> {
  const current = context.getStore();
  if (!current) return run();
  const previous = current.stage;
  current.stage = stage;
  try {
    const result = await run();
    current.stage = previous;
    return result;
  }
  catch (error) {
    current.failure ??= { stage: current.stage, elapsedMs: elapsed(current.start), cause: safeCause(error) };
    throw error;
  }
}

export function withNativeWriterDiagnostics<T>(phase: Phase, role: 'workload' | 'supervisor', deadline: number,
  run: () => Promise<T>, emit: (data: string) => void = data => console.error(data)): Promise<T> {
  const observation: Observation = { phase, role, deadline, start: performance.now(), stage: phase === 'create' ? 'actor-create' : 'actor-start' };
  return context.run(observation, async () => {
    try { return await run(); }
    catch (error) {
      try {
        const failure = observation.failure ?? { stage: observation.stage, elapsedMs: elapsed(observation.start), cause: safeCause(error) };
        const now = performance.now(), remaining = Number.isFinite(deadline) ? Math.max(0, Math.min(90000, Math.floor(deadline - now))) : 0;
        emit(JSON.stringify({ event: 'machine-native-writer-failed', phase, role, stage: failure.stage,
          ...failure.cause, failedAtMs: failure.elapsedMs, elapsedMs: elapsed(observation.start), budgetRemainingMs: remaining,
          budget: Number.isFinite(deadline) && now < deadline ? 'open' : 'elapsed' }));
      } catch { /* Optional diagnostics cannot replace the original failure or settle uncertainty. */ }
      throw error;
    }
  });
}

function elapsed(start: number): number { return Math.max(0, Math.floor(performance.now() - start)); }

function safeCause(error: unknown): { causeCode: string; httpStatus?: number } {
  try {
    const known = error !== null && typeof error === 'object' ? causes.get(error) : undefined;
    if (known) return known;
    // An own data descriptor only; never invoke error getters/toJSON/string conversion.
    const descriptor = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code') : undefined;
    const code: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
    if (typeof code === 'string' && syscallCodes.has(code)) return { causeCode: code };
  } catch { /* An exotic thrown object is still only a fixed refusal code. */ }
  return { causeCode: 'validation_refused' };
}
