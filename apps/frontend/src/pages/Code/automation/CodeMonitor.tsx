import type { CodeCapabilities } from '@gaia-framework/code-preview-client';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useServices } from '../../../hooks/useServices';
import { monitorPlan, type MonitorSource } from './codeAutomation';

type Action = 'watch' | 'draft';

function alertDescription(source: MonitorSource) {
  return 'routineId' in source
    ? 'Check the latest run of this routine version every 5 minutes. Alert once if it fails or is blocked.'
    : 'Check this commit every 5 minutes. Alert once if CI fails.';
}

export function CodeMonitor({ source, caps }: Readonly<{ source: MonitorSource; caps: CodeCapabilities }>) {
  const { watchersService, workflowsService } = useServices();
  const [pending, setPending] = useState<Action>();
  const [watch, setWatch] = useState('');
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const tickets = useRef<Partial<Record<Action, string>>>({});
  const busy = useRef(false);
  async function create(action: Action) {
    if (busy.current) return;
    busy.current = true;
    setPending(action);
    setError('');
    try {
      const { watcher, workflow, matches } = monitorPlan(source);
      const key = (tickets.current[action] ??= crypto.randomUUID());
      const options = { headers: { 'Idempotency-Key': key } };
      if (action === 'watch') {
        const existing = (await watchersService.list()).some(matches);
        if (!existing) await watchersService.create(watcher, options);
        setWatch(existing ? 'An alert is already active.' : 'Alert enabled.');
      } else {
        const result = await workflowsService.create(workflow, options);
        setDraft(result.id);
      }
    } catch {
      setError(
        action === 'watch'
          ? 'Could not confirm the alert. Check Watchers or try again.'
          : 'Could not confirm the draft. Check Workflows or try again.',
      );
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }
  const { statusAlerts: alerts, statusWorkflows: workflows } = caps;
  if (!caps.statusTools || (!alerts && !workflows)) return null;
  const singleLabel = alerts ? 'Failure alert' : 'Workflow draft';
  return (
    <details className="gc-integrations">
      <summary>{alerts && workflows ? 'Alerts and workflows' : singleLabel}</summary>
      <p>
        {alerts
          ? alertDescription(source)
          : 'Save a read-only status check with a notification when attention is needed.'}
      </p>
      <div className="gc-bar justify-content-start gap-2">
        {alerts && !watch && (
          <button type="button" disabled={!!pending} onClick={() => void create('watch')}>
            {pending === 'watch' ? 'Checking alerts…' : 'Enable alert'}
          </button>
        )}
        {workflows && !draft && (
          <button type="button" disabled={!!pending} onClick={() => void create('draft')}>
            {pending === 'draft' ? 'Creating draft…' : 'Create workflow draft'}
          </button>
        )}
      </div>
      <output className="d-block">
        {watch && (
          <span className="d-block">
            {watch} <Link to="/watchers">Manage alerts</Link>
          </span>
        )}
        {draft && (
          <span className="d-block">
            Draft saved. <Link to={'/workflows/' + encodeURIComponent(draft)}>Review workflow</Link>
          </span>
        )}
        {error}
      </output>
      {workflows && <small>Drafts stay inactive until you publish and run them.</small>}
    </details>
  );
}
