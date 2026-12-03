interface FleetReadQueue {
  current: Promise<void> | null;
}

/** Queue a fresh read after earlier work, including failed reads. Callers coalesce background polls. */
export function enqueueFleetRead(queue: FleetReadQueue, read: () => Promise<void>): Promise<void> {
  const pending = queue.current ?? Promise.resolve();
  const request = pending.then(read, read).finally(() => {
    if (queue.current === request) queue.current = null;
  });
  queue.current = request;
  return request;
}
