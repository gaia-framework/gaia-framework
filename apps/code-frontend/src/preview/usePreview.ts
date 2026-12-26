import { useEffect, useState } from 'react';

// A worker belongs to one mounted preview. Switching documents terminates
// parsing immediately, even while a large input is still being tokenized.
export function usePreview<T>(create: () => Worker, input: string | { path: string; text: string }) {
  const [result, setResult] = useState<{ input: typeof input; value: T | null }>();
  useEffect(() => {
    let worker: Worker | undefined;
    let active = true;
    function dispose() {
      active = false;
      if (!worker) return;
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
      worker.terminate();
      worker = undefined;
    }
    function finish(value: T | null) {
      if (active) setResult({ input, value });
      dispose();
    }
    try {
      worker = create();
      worker.onmessage = (event: MessageEvent<T | null>) => finish(event.data);
      worker.onmessageerror = worker.onerror = () => finish(null);
      worker.postMessage(input);
    } catch {
      finish(null);
    }
    return dispose;
  }, [input, create]);
  return result?.input === input ? result.value : undefined;
}
