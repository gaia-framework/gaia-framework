import { verification } from './verification';
import { useState } from 'react';
import type {
  CodeClient,
  CodeCapabilities,
  CodeSummary,
  Organization,
} from '@gaia-framework/code-preview-client';
import { available, pendingChecks, runCheckBatch } from '../linked/linked';

interface Props {
  api: CodeClient;
  caps: CodeCapabilities;
  rows: CodeSummary[];
  org: Organization;
  busy: boolean;
  setBusy: (value: boolean) => void;
  loaded: (value: Organization) => void;
  refresh: () => void;
  open: (id: string) => void;
}

const labels = {
  accepted: 'Request accepted',
  denied: 'Access unavailable',
  outdated: 'Review changed',
  uncertain: 'Unconfirmed · refresh and resume',
  rejected: 'Request declined',
};

export function CheckBatch({ api, caps, rows, org, busy, setBusy, loaded, refresh, open }: Props) {
  const [ids, select] = useState<string[]>([]);
  const [message, notify] = useState('');
  const [states, update] = useState<Record<string, string>>({});
  const saved = org.checkBatch ?? [];
  const shown = saved.length ? saved.map((item) => item.sessionId) : ids;
  const choices = saved.length
    ? shown.map((id) => rows.find((row) => row.id === id))
    : rows.filter((row) => row.state === 'review');
  const filtered = choices.some((row) => !row);
  async function results() {
    setBusy(true);
    notify('Reading the latest reviews…');
    update({});
    try {
      const status: Record<string, string> = {};
      for (const entry of saved) {
        const row = await api.get(entry.sessionId);
        const review = row.review;
        if (row.id !== entry.sessionId) throw Error('Task changed');
        status[row.id] =
          row.state !== 'review' || !review
            ? row.state
            : review.revision !== entry.revision
              ? 'Revision changed · open task'
              : verification(review.checks).label + ' · ' + review.revision.slice(0, 9);
      }
      update(status);
      notify('Latest saved results for these revisions. Refresh again if a task is running.');
    } catch {
      notify('Results unavailable. Reopen Linked tasks to refresh your access.');
    } finally {
      setBusy(false);
    }
  }

  async function run() {
    setBusy(true);
    update({});
    notify('Confirming current reviews…');
    try {
      const sessions = await Promise.all(shown.map((id) => api.get(id)));
      if (
        !saved.length &&
        sessions.some(
          (row, i) =>
            row.id !== shown[i] ||
            row.version !== rows.find((item) => item.id === row.id)?.version ||
            !available(row, caps).checks,
        )
      ) {
        notify('A task changed or cannot run checks. Refresh and review your selection.');
        refresh();
        return;
      }
      const current = saved.length
        ? await api.organization()
        : await api.organization({
            version: org.version,
            action: 'saveCheckBatch',
            reviews: sessions.map((row) => ({
              sessionId: row.id,
              version: row.version,
              revision: row.review!.revision,
            })),
          });
      loaded(current);
      const batch = current.checkBatch;
      if (
        !batch ||
        batch.length !== shown.length ||
        batch.some(
          (entry, index) =>
            entry.sessionId !== shown[index] || (saved.length && entry.requestId !== saved[index].requestId),
        )
      ) {
        notify('The saved group changed. Review it before continuing.');
        return;
      }
      const pending = pendingChecks(batch, sessions, caps);
      if (!saved.length && pending.length !== sessions.length) throw Error('Review mismatch');
      const status: Record<string, string> = {};
      for (const row of sessions) status[row.id] = 'Skipped · review changed or unavailable';
      for (const op of pending) status[op.id] = 'Waiting';
      update({ ...status });
      notify('Sending checks in pairs…');
      const results = await runCheckBatch(api, pending);
      pending.forEach((op, i) => {
        status[op.id] = results[i] ? labels[results[i].state] : 'Not sent';
      });
      update({ ...status });
      const accepted = results.filter((result) => result.state === 'accepted').length;
      notify(
        pending.length
          ? accepted + ' of ' + pending.length + ' requests accepted. Open each task for test results.'
          : 'No unchanged tasks remain to run. Open each task for test results.',
      );
      refresh();
    } catch {
      notify('Could not confirm the group. Reopen Linked tasks to check the saved requests.');
    } finally {
      setBusy(false);
    }
  }
  async function forget() {
    setBusy(true);
    try {
      loaded(await api.organization({ version: org.version, action: 'forgetCheckBatch' }));
      select([]);
      update({});
      notify('Group cleared. Running tasks continue.');
    } catch {
      notify('Could not clear the group. Reopen Linked tasks to refresh.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="batch-checks">
      <summary>{saved.length ? 'Saved check group · ' + saved.length : 'Check a group of tasks'}</summary>
      <p>
        {saved.length
          ? 'Resume sends only unchanged reviews with their original request IDs.'
          : 'Select 2–8 reviews. Checks run independently, up to two at a time. No files or prompts are shared.'}
      </p>
      <div className="batch-rows">
        {choices.map((row, index) =>
          row ? (
            <div key={row.id} className="batch-row">
              <label>
                {!saved.length && (
                  <input
                    type="checkbox"
                    checked={ids.includes(row.id)}
                    disabled={busy || (ids.length >= 8 && !ids.includes(row.id))}
                    onChange={(e) =>
                      select(e.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))
                    }
                  />
                )}
                <span>
                  <b>{row.repository}</b> · {row.title}
                  <small title={row.branch}>
                    {/^gaia\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.branch)
                      ? row.branch.slice(0, 13)
                      : row.branch}
                    {' · '}
                    {states[row.id] ?? row.state}
                  </small>
                </span>
              </label>
              {!!saved.length && (
                <button
                  disabled={busy}
                  onClick={() => open(row.id)}
                  aria-label={'Open task ' + row.repository + ' · ' + row.title}
                >
                  Open task
                </button>
              )}
            </div>
          ) : (
            <p key={index}>Task outside this filter</p>
          ),
        )}
      </div>
      <div className="link-actions">
        <button disabled={busy || shown.length < 2 || filtered} onClick={run}>
          {saved.length ? 'Resume unchanged checks' : 'Run selected checks (' + ids.length + ')'}
        </button>
        {!!saved.length && (
          <>
            <button disabled={busy || filtered} onClick={results}>
              Refresh results
            </button>
            <button disabled={busy} onClick={forget}>
              Forget group
            </button>
          </>
        )}
      </div>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
