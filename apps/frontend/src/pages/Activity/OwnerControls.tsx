import { useState } from 'react';
import type { DelegationCapabilities } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';

type Props = { caps: DelegationCapabilities; saved: (settings: DelegationCapabilities) => void };

export function OwnerControls({ caps, saved }: Readonly<Props>) {
  const { activityService } = useServices();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [revision] = useState(caps.policyRevision);
  const stale = revision !== caps.policyRevision;
  const ceiling = caps.dailyChangeLimit;
  if (ceiling == null || !caps.enabled) return null;

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const limit = String(data.get('dailyLimit') ?? '').trim();
    setBusy(true);
    try {
      const next = await activityService.updatePolicy({
        revision,
        frozen: caps.frozen,
        ...(caps.mode === 'execute' ? { ownerDailyLimit: limit ? Number(limit) : null } : {}),
        ...(caps.contextAvailable ? { contextAllowed: data.has('contextAllowed') } : {}),
      });
      saved(next);
    } catch {
      setNotice('Couldn’t save changes. Refresh Activity to check permissions.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="activity-card activity-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <h2>Delegation controls</h2>
      {caps.metrics && (
        <details className="activity-health">
          <summary>
            Activity health ·{' '}
            {caps.metrics.uncertain
              ? 'Review needed'
              : caps.metrics.pendingNotifications
                ? 'Delivery pending'
                : 'Up to date'}
          </summary>
          <p>
            {caps.metrics.completed} completed · {caps.metrics.failed} failed · {caps.metrics.uncertain}{' '}
            unconfirmed
          </p>
          <p>
            {caps.metrics.pendingNotifications} notifications waiting
            {caps.metrics.pendingNotifications
              ? ' · Oldest waiting ' + caps.metrics.oldestPendingSeconds + 's'
              : ''}
          </p>
          <small>
            {caps.metrics.retries} retries · {caps.metrics.duplicateChangesBlocked} duplicate changes
            prevented
          </small>
        </details>
      )}
      {caps.mode === 'execute' && (
        <>
          <label>
            {"Changes per day"}
            <input
              type="number"
              name="dailyLimit"
              min={0}
              max={ceiling}
              step={1}
              defaultValue={caps.ownerDailyLimit ?? ''}
              placeholder={'Server limit · ' + ceiling}
            />
          </label>
          <small>
            {caps.dailyChangesUsed ?? 0} used today · Server limit {ceiling} · Resets at midnight UTC. Leave
            blank for the server limit. Zero stops new changes.
          </small>
        </>
      )}
      {caps.contextAvailable && (
        <label className="activity-check">
          <input type="checkbox" name="contextAllowed" defaultChecked={caps.contextAllowed !== false} />
          {"Allow selected references and one-time handoff codes"}
        </label>
      )}
      <p>
        Saving invalidates pending codes, selections and advance permissions. Already scheduled work has
        separate controls.
      </p>
      {stale && <p role="alert">Controls changed elsewhere. Reopen this panel to review them.</p>}
      {notice && <p role="alert">{notice}</p>}
      <div>
        <button type="submit" className="activity-primary" disabled={busy || stale}>
          {busy ? 'Saving…' : 'Save controls'}
        </button>
      </div>
    </form>
  );
}
