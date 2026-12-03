/** Bound background delegation reads without postponing them during a continuous event stream. */
export function createSubagentRefreshScheduler(refresh: () => void, intervalMs: number) {
  let lastRefreshAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const immediate = (action = refresh) => {
    if (disposed) return;
    clearTimeout(timer);
    timer = undefined;
    lastRefreshAt = Date.now();
    action();
  };
  const schedule = () => {
    if (disposed || timer !== undefined) return;
    const remaining = Math.max(0, intervalMs - (Date.now() - lastRefreshAt));
    if (!remaining) immediate();
    else timer = setTimeout(() => immediate(), remaining);
  };

  return {
    immediate,
    schedule,
    dispose: () => { disposed = true; clearTimeout(timer); timer = undefined; },
  };
}
