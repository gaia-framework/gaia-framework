import { Button } from 'react-bootstrap';
import type { AdaptiveIdentitySettings } from '@gaia-framework/browser-sdk';

export function IdentityWorkerStatus({
  worker,
  refresh,
  busy,
}: Readonly<{
  worker: AdaptiveIdentitySettings['worker'];
  refresh: () => void;
  busy: boolean;
}>) {
  const age = worker?.oldestPendingAgeMs;
  return (
    <details className="mb-3">
      <summary>Reflection worker · {worker?.status ?? 'status unknown'}</summary>
      <p>
        {worker?.lastSeenAt
          ? 'Last heartbeat: ' + new Date(worker.lastSeenAt).toLocaleString()
          : 'No heartbeat reported.'}
      </p>
      {age != null && <p>Oldest pending work: {Math.floor(age / 60_000)} min.</p>}
      {worker && age == null && <p>No pending work reported.</p>}
      <Button size="sm" variant="outline-secondary" disabled={busy} onClick={refresh}>
        Refresh worker status
      </Button>
    </details>
  );
}
