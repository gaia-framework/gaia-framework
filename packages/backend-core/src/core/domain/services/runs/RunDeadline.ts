/** Node timers clamp delays above 2^31-1; re-arm long deadlines instead of expiring immediately. */
export function scheduleRunDeadline(deadlineAt: number, expire: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const check = () => {
    if (stopped) return;

    const remaining = deadlineAt - Date.now();

    if (remaining <= 0) {
      expire();
    } else {
      timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    }
  };

  check();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
