import type { CodeCapabilities } from '@gaia-framework/code-preview-client';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useServices } from '../../../hooks/useServices';
import { monitorPlan, type MonitorSource } from './codeAutomation';

type Action = 'watch' | 'draft';

export function CodeMonitor({ source, caps }: { source: MonitorSource; caps: CodeCapabilities }) {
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
        const existing = (await watchersService.list()).find(matches);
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
  return (
    <details className="gc-integrations">
      <summary>
        {alerts && workflows ? 'Alerts and workflows' : alerts ? 'Failure alert' : 'Workflow draft'}
      </summary>
      <p>
        {!alerts
          ? 'Save a read-only status check with a notification when attention is needed.'
          : 'routineId' in source
            ? 'Check the latest run of this routine version every 5 minutes. Alert once if it fails or is blocked.'
            : 'Check this commit every 5 minutes. Alert once if CI fails.'}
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
      <div role="status">
        {watch && (
          <div>
            {watch} <Link to="/watchers">Manage alerts</Link>
          </div>
        )}
        {draft && (
          <div>
            Draft saved. <Link to={'/workflows/' + encodeURIComponent(draft)}>Review workflow</Link>
          </div>
        )}
        {error}
      </div>
      {workflows && <small>Drafts stay inactive until you publish and run them.</small>}
    </details>
  );
}
