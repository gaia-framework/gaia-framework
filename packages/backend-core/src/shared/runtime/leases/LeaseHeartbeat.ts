export interface LeaseHeartbeat {
  readonly signal: AbortSignal;
  assertOwned(): Promise<void>;
  release(targetId: string): void;
  stop(): Promise<void>;
}

export interface StartLeaseHeartbeatOptions {
  targetIds: string[];
  leaseDurationMs: number;
  renew(targetIds: string[], leaseExpiresAt: Date): Promise<number>;
  lostError: string;
  renewalError: string;
}

export function startLeaseHeartbeat(
  options: StartLeaseHeartbeatOptions,
): LeaseHeartbeat {
  const activeTargetIds = new Set(options.targetIds);
  const abortController = new AbortController();
  let leaseFailure: Error | undefined;
  let renewalInFlight = Promise.resolve();
  let renewalRunning = false;
  const renewalIntervalMs = Math.max(
    1,
    Math.floor(options.leaseDurationMs / 3),
  );
  const renew = () => {
    if (renewalRunning || activeTargetIds.size === 0 || leaseFailure) return;
    renewalRunning = true;
    const renewingIds = [...activeTargetIds];
    renewalInFlight = options.renew(
      renewingIds,
      new Date(Date.now() + options.leaseDurationMs),
    ).then(renewedCount => {
      if (renewedCount !== renewingIds.length) {
        leaseFailure = new Error(options.lostError);
        abortController.abort(leaseFailure);
      }
    }).catch(() => {
      leaseFailure = new Error(options.renewalError);
      abortController.abort(leaseFailure);
    }).finally(() => {
      renewalRunning = false;
    });
  };
  const timer = setInterval(renew, renewalIntervalMs);
  timer.unref?.();

  return {
    signal: abortController.signal,
    assertOwned: async () => {
      await renewalInFlight;
      if (leaseFailure) throw leaseFailure;
    },
    release: targetId => {
      activeTargetIds.delete(targetId);
    },
    stop: async () => {
      clearInterval(timer);
      await renewalInFlight;
    },
  };
}
