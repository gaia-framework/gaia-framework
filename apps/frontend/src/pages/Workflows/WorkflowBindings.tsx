import { readable } from './workflowGraph';
import { useEffect, useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import type {
  ConnectedDevice,
  Watcher,
  WorkflowBinding,
  WorkflowBindingInput,
  WorkflowCapabilities,
  WorkflowVersion,
} from '@gaia-framework/browser-sdk';
import { trustedWorkflowDevice, workflowDeviceEvents } from './workflowDevices';
import { useServices } from '../../hooks/useServices';
import { WorkflowGitHubTrigger } from './WorkflowGitHubTrigger';
import { Field } from './WorkflowFields';
import { runtimeAcceptsWork, WorkflowRuntimeField } from './WorkflowRuntimeField';
import { messageOf, useWorkflowAction } from './useWorkflowAction';

type Source = WorkflowBindingInput['source'];
export default function WorkflowBindings({
  id,
  projectId,
  versions,
  caps,
}: Readonly<{
  id: string;
  projectId: string | null;
  versions: WorkflowVersion[];
  caps: WorkflowCapabilities;
}>) {
  const { workflowsService: api, watchersService, connectedDevicesService } = useServices();
  const [rows, setRows] = useState<WorkflowBinding[]>([]);
  const [watchers, setWatchers] = useState<Watcher[]>([]);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [source, setSource] = useState<Source>({ kind: 'watcher', id: '' });
  const [mapping, setMapping] = useState('{}');
  const [version, setVersion] = useState(versions[0]?.version || 0);
  const [profile, setProfile] = useState('');
  const [retire, setRetire] = useState('');
  const [loadError, setLoadError] = useState('');
  const { busy, error, act } = useWorkflowAction();
  useEffect(() => {
    const controller = new AbortController();
    api
      .bindings(id, { signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) setRows(items);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setLoadError(messageOf(cause));
      });
    return () => controller.abort();
  }, [api, id]);
  useEffect(() => {
    const controller = new AbortController();
    if (source.kind === 'watcher')
      watchersService
        .list({ signal: controller.signal })
        .then((items) => {
          if (!controller.signal.aborted)
            setWatchers(
              items.filter((w) => w.engine !== 'device_rule' && (w.contextScope?.projectId ?? null) === projectId),
            );
        })
        .catch((cause) => {
          if (!controller.signal.aborted) setLoadError(messageOf(cause));
        });
    if (source.kind === 'device_event')
      connectedDevicesService
        .listDevices()
        .then((items) => {
          if (!controller.signal.aborted) setDevices(items.filter(trustedWorkflowDevice));
        })
        .catch((cause) => {
          if (!controller.signal.aborted) setLoadError(messageOf(cause));
        });
    return () => controller.abort();
  }, [source.kind, projectId, watchersService, connectedDevicesService]);
  function choose(kind: Source['kind']) {
    if (kind === 'schedule')
      setSource({ kind, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', recurrenceRule: '' });
    else if (kind === 'device_event') setSource({ kind, id: '', event: '' });
    else if (kind === 'github_webhook')
      setSource({ kind, installationId: '', repositoryId: '', repository: '', event: 'pull_request' });
    else setSource({ kind, id: '' });
  }
  return (
    <div className="wf-run-columns">
      <section className="wf-panel">
        <h3>Configured triggers</h3>
        {loadError && <Alert variant="danger">{loadError}</Alert>}
        {rows.length === 0 && !loadError && <p className="wf-muted">No triggers configured.</p>}
        <ul className="wf-history">
          {rows.map((row) => (
            <li key={row.id}>
              <strong>{readable(row.source.kind)}</strong> <span className={'wf-status wf-status-' + row.status}>{readable(row.status)}</span>
              <p className="wf-muted">
                Version {row.version} · Generation {row.generation} · {row.runtimeProfile || 'Default runtime'}
              </p>
              <details>
                <summary>Source and mapping</summary>
                <pre>{JSON.stringify({ source: row.source, mapping: row.mapping }, null, 2)}</pre>
              </details>
              {row.status !== 'retired' && (
                <div className="wf-row">
                  <Button
                    size="sm"
                    variant="outline-secondary"
                    disabled={busy}
                    onClick={() =>
                      void act(row.id, async () => {
                        await api.updateBinding(id, row.id, { status: row.status === 'active' ? 'paused' : 'active' });
                        setRows(await api.bindings(id));
                      })
                    }
                  >
                    {row.status === 'active' ? 'Pause' : 'Activate'}
                  </Button>
                  <Button variant="outline-danger" size="sm" disabled={busy} onClick={() => setRetire(row.id)}>
                    Retire
                  </Button>
                </div>
              )}
              {retire === row.id && (
                <Alert variant="warning">
                  Retire this trigger? Its existing executions keep their history.
                  <div className="wf-row">
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void act('retire:' + row.id, async () => {
                          await api.retireBinding(id, row.id);
                          setRetire('');
                          setRows(await api.bindings(id));
                        })
                      }
                    >
                      Confirm retirement
                    </Button>
                    <Button variant="outline-secondary" size="sm" onClick={() => setRetire('')}>
                      Keep trigger
                    </Button>
                  </div>
                </Alert>
              )}
            </li>
          ))}
        </ul>
      </section>
      <form
        className="wf-panel"
        onSubmit={(e) => {
          e.preventDefault();
          void act('bind', async () => {
            const fields = JSON.parse(mapping) as Record<string, unknown>;
            if (
              !fields ||
              typeof fields !== 'object' ||
              Array.isArray(fields) ||
              !Object.values(fields).every((path) => Array.isArray(path) && path.every((p) => typeof p === 'string'))
            )
              throw new Error('Map each input field to a list of source field names.');
            const row = await api.bind(id, {
              version,
              source,
              mapping: fields as Record<string, string[]>,
              ...(profile && { runtimeProfile: profile }),
            });
            setRows((current) => [row, ...current]);
          });
        }}
      >
        <h3>Add trigger</h3>
        {error && <Alert variant="danger">{error}</Alert>}
        <Field label="Published version">
          <select required value={version || ''} onChange={(e) => setVersion(Number(e.target.value))}>
            <option value="">Choose version</option>
            {versions.map((item) => (
              <option key={item.version} value={item.version}>
                {item.version}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Trigger source">
          <select value={source.kind} onChange={(e) => choose(e.target.value as Source['kind'])}>
            <option value="watcher">Watcher match</option>
            <option value="schedule">Schedule</option>
            <option value="device_event">Device event</option>
            <option value="webhook">Authenticated webhook</option>
            <option value="github_webhook">GitHub pull request</option>
          </select>
        </Field>
        <SourceFields source={source} setSource={setSource} devices={devices} watchers={watchers} />
        <Field label="Input mapping (JSON)">
          <textarea
            className="wf-code"
            value={mapping}
            onChange={(e) => setMapping(e.target.value)}
            placeholder='{"number":["pull_request","number"]}'
          />
        </Field>
        <WorkflowRuntimeField caps={caps} value={profile} change={setProfile} />
        {!runtimeAcceptsWork(caps, profile) && <p role="status">This runtime is unavailable for new triggers.</p>}
        <Button type="submit" disabled={busy || !versions.length || !runtimeAcceptsWork(caps, profile)}>
          Add trigger
        </Button>
      </form>
    </div>
  );
}

interface SourceProps {
  source: Source;
  setSource: (value: Source) => void;
  watchers: Watcher[];
  devices: ConnectedDevice[];
}
function SourceFields({ source, setSource, devices, watchers }: Readonly<SourceProps>) {
  if (source.kind === 'device_event')
    return <DeviceEventFields source={source} setSource={setSource} devices={devices} />;
  return (
    <>
      {source.kind === 'watcher' && (
        <Field label="Watcher">
          <select required value={source.id} onChange={(e) => setSource({ ...source, id: e.target.value })}>
            <option value="">Choose watcher</option>
            {watchers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name || w.instruction}
              </option>
            ))}
          </select>
        </Field>
      )}
      {source.kind === 'watcher' && (
        <Field label="Start executions">
          <select
            value={source.mode ?? 'per-match'}
            onChange={(e) => setSource({ ...source, mode: e.target.value === 'per-item' ? 'per-item' : 'per-match' })}
          >
            <option value="per-match">Once per matching check</option>
            <option value="per-item">Once per qualifying item</option>
          </select>
          {source.mode === 'per-item' && <small>Map input fields from the qualifying item under “item”.</small>}
        </Field>
      )}
      {source.kind === 'schedule' && (
        <>
          <Field label="Recurrence rule">
            <input
              required
              value={source.recurrenceRule}
              placeholder="0 9 * * *"
              onChange={(e) => setSource({ ...source, recurrenceRule: e.target.value })}
            />
          </Field>
          <Field label="Time zone">
            <input
              required
              value={source.timezone}
              onChange={(e) => setSource({ ...source, timezone: e.target.value })}
            />
          </Field>
          <Field label="Missed occurrences to run">
            <input
              required
              type="number"
              min={1}
              max={32}
              value={source.catchUpLimit ?? 1}
              onChange={(e) => setSource({ ...source, catchUpLimit: Number(e.target.value) })}
            />
          </Field>
        </>
      )}
      {source.kind === 'webhook' && (
        <Field label="Webhook source ID">
          <input required value={source.id} onChange={(e) => setSource({ ...source, id: e.target.value })} />
        </Field>
      )}
      {source.kind === 'github_webhook' && <WorkflowGitHubTrigger source={source} change={setSource} />}
    </>
  );
}

function DeviceEventFields({
  source,
  setSource,
  devices,
}: Pick<SourceProps, 'setSource' | 'devices'> & { source: Extract<Source, { kind: 'device_event' }> }) {
  const selectedDevice = devices.find((device) => device.id === source.id);
  const events = workflowDeviceEvents(selectedDevice);
  return (
    <>
      <Field label="Device">
        <select required value={source.id} onChange={(e) => setSource({ ...source, id: e.target.value, event: '' })}>
          <option value="">Choose device</option>
          {devices.map((device) => (
            <option key={device.id} value={device.id}>
              {device.label || device.id}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Event">
        <select
          required
          disabled={!source.id}
          value={source.event}
          onChange={(e) => setSource({ ...source, event: e.target.value })}
        >
          <option value="">{source.id ? 'Choose an advertised event' : 'Choose a device first'}</option>
          {events.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Stream key">
        <input
          value={source.streamKey ?? ''}
          onChange={(e) => setSource({ ...source, streamKey: e.target.value || undefined })}
        />
      </Field>
    </>
  );
}
