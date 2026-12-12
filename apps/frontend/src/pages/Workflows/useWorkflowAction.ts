import { useRef, useState } from 'react';

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to complete the workflow request.';
}

/** Retain the key after an uncertain transport result so the next click can recover the same mutation. */
export function useWorkflowAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<number>();
  const running = useRef(false);
  const retryKeys = useRef(new Map<string, string>());
  async function act(scope: string, action: (key: string) => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setStatus(undefined);
    const key = retryKeys.current.get(scope) ?? crypto.randomUUID();
    retryKeys.current.set(scope, key);
    try {
      await action(key);
      retryKeys.current.delete(scope);
    } catch (cause) {
      setError(messageOf(cause));
      if (cause && typeof cause === 'object' && 'status' in cause && typeof cause.status === 'number')
        setStatus(cause.status);
    } finally {
      setBusy(false);
      running.current = false;
    }
  }
  return { busy, error, status, act, clearError: () => setError('') };
}

export type WorkflowAction = ReturnType<typeof useWorkflowAction>['act'];
