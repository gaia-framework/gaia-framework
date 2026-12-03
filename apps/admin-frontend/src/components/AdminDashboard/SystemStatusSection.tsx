import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, CircularProgress } from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import type { AdminOperationsStatus } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { config } from '../../config/config';
import { getAdminEnvironment } from '../../utils/adminEnvironment';
import { AdminPageHeader, AdminSectionCard, AdminEmptyState } from './AdminPresentation';
import { formatAdminDate } from '../../utils/adminDates';
import './AdminOperations.css';

export default function SystemStatusSection() {
  const { adminSystemService } = useServices();
  const [status, setStatus] = useState<AdminOperationsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await adminSystemService.getStatus();
      if (request === generation.current) setStatus(result);
    } catch {
      if (request === generation.current) setFailed(true);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [adminSystemService]);
  useEffect(() => {
    void refresh();
    return () => { generation.current += 1; };
  }, [refresh]);
  const environment = getAdminEnvironment(config.environment, config.apiBaseUrl);
  return <div className="admin-operations-page">
    <AdminPageHeader title="System status" description="Readiness of the backend process responding to this request."
      actions={<Button variant="outlined" startIcon={<RefreshIcon />} onClick={() => void refresh()} disabled={loading}>{loading ? 'Checking…' : 'Refresh status'}</Button>} />
    {failed && <Alert severity="warning" sx={{ mb: 3 }}>{status ? 'Refresh failed. The last successful snapshot is shown below and may be out of date.' : 'System status is unavailable. Try refreshing.'}</Alert>}
    {loading && !status && <div className="admin-data-loading" role="status"><CircularProgress size={24} />Checking backend readiness…</div>}
    {status && <>
      <section className="admin-readiness" aria-label="Backend readiness" aria-busy={loading}>
        <span className={`admin-status admin-status--${status.ready ? 'success' : 'danger'}`}>{status.ready ? 'Ready' : 'Not ready'}</span>
        <div><h2>Backend {status.ready ? 'ready' : 'not ready'}</h2><p>Last checked: {formatAdminDate(status.observedAt)}{failed ? ' · Stale snapshot' : ''}</p></div>
      </section>
      <div className="admin-operations-grid">
        <AdminSectionCard title="Dependencies" description="Checks registered by this backend process.">
          {Object.keys(status.dependencies).length ? <ul className="admin-dependency-list">{Object.entries(status.dependencies).map(([name, state]) => <li key={name}><span>{name}</span><span className={`admin-status admin-status--${state === 'ready' ? 'success' : 'danger'}`}>{state === 'ready' ? 'Ready' : 'Unavailable'}</span></li>)}</ul>
            : <AdminEmptyState title="No dependency checks reported" description="This response does not establish the health of unregistered services." />}
        </AdminSectionCard>
        <AdminSectionCard title="Deployment" description="Build and runtime information reported by the backend.">
          <dl className="admin-detail-list">
            <div><dt>Environment</dt><dd>{environment.label}</dd></div>
            <div><dt>Connected API</dt><dd>{environment.host}</dd></div>
            <div><dt>Version</dt><dd>{status.version && status.version !== 'unknown' ? status.version : 'Unavailable'}</dd></div>
            <div><dt>Commit</dt><dd><code>{status.commit || 'Unavailable'}</code></dd></div>
            <div><dt>Deployment mode</dt><dd>{status.deploymentMode}</dd></div>
            <div><dt>Process role</dt><dd>{status.processRole}</dd></div>
            <div><dt>Migration mode</dt><dd>{status.migrationMode}</dd></div>
          </dl>
        </AdminSectionCard>
      </div>
      <p className="admin-operations-note">This snapshot covers one responding process. It does not certify every replica or external provider.</p>
    </>}
  </div>;
}
