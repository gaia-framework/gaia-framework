import { useEffect, useState } from 'react';
import type { WorkflowCapabilities } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { IntegrationsService } from '../../services/IntegrationsService';
import { Field } from './WorkflowFields';
import { messageOf } from './useWorkflowAction';

type Source = WorkflowCapabilities['functions'][number]['accountSource'];
async function choices(api: IntegrationsService, source: Source) {
  switch (source) {
    case 'github-installation':
      return (await api.getGithubAppInstallations('linked')).map((item) => ({
        id: String(item.id ?? item.installationId),
        label: item.accountLogin,
      }));
    case 'mcp-connection':
      return (await api.personalMcp.listMcpEndpoints()).servers.map(({ id, label }) => ({ id, label }));
    case 'spotify-account':
      return (await api.getConnectedIntegrations())
        .filter((a) => a.provider === 'spotify' && a.providerAccountId)
        .map((a) => ({ id: a.providerAccountId!, label: a.providerAccountUsername || a.providerAccountId! }));
    default:
      return [];
  }
}
interface AccountFieldProps {
  source: Source;
  label?: string;
  required?: boolean;
  value: string;
  change: (value: string) => void;
}

export function WorkflowAccountField(props: AccountFieldProps) {
  const { source, value, change, required, label } = props;
  if (!source && !value) return null;
  if (source === 'manual' || !source) {
    return (
      <Field label={label || 'Account ID'}>
        <input value={value} required={required} onChange={(e) => change(e.target.value)} />
      </Field>
    );
  }
  return <CatalogAccountField {...props} />;
}

function CatalogAccountField({ source, label, required, value, change }: AccountFieldProps) {
  const { integrationsService } = useServices();
  const [options, setOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setOptions([]);
    setBusy(true);
    setError('');
    choices(integrationsService, source)
      .then((items) => {
        if (active) setOptions(items);
      })
      .catch((reason) => {
        if (active) setError(messageOf(reason));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [integrationsService, source, attempt]);
  return (
    <>
      <Field label={label ?? (source === 'mcp-connection' ? 'MCP connection' : 'Connected account')}>
        <select required={required} value={value} onChange={(e) => change(e.target.value)}>
          <option value="">{required ? 'Choose a connection' : 'Use default'}</option>
          {value && !options.some((item) => item.id === value) && (
            <option value={value}>Saved selection · {value}</option>
          )}
          {options.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label || item.id}
            </option>
          ))}
        </select>
      </Field>
      {busy && <small role="status">Loading connections…</small>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" className="wf-link-button" onClick={() => setAttempt((v) => v + 1)}>
            Retry connections
          </button>
        </p>
      )}
      {required && !busy && !error && !options.length && <small>No eligible connections available.</small>}
    </>
  );
}
