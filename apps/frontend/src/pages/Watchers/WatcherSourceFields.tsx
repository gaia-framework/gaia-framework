import { useEffect, useState } from 'react';
import { Alert, Form, Spinner } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import type { ConnectedDevice, ToolInfo } from '@gaia-framework/browser-sdk';
import WatcherArguments from './WatcherArguments';
import { useServices } from '../../hooks/useServices';

export interface SourceFields {
  kind: 'tool' | 'device_event';
  functionName: string;
  argumentsText: string;
  deviceId: string;
  eventType: string;
  streamKey: string;
}

interface SourceEditorProps {
  source: SourceFields;
  onChange: (source: SourceFields) => void;
}

export default function WatcherSourceFields({ source, onChange }: Readonly<SourceEditorProps>) {
  const { toolService, connectedDevicesService } = useServices();
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let current = true;
    setError('');
    setLoading(true);

    async function loadCatalog() {
      try {
        if (source.kind === 'tool') {
          const catalog = await toolService.listTools();
          if (current) setTools(catalog);
        } else {
          const catalog = await connectedDevicesService.listDevices();
          if (current) setDevices(catalog.filter(device => device.status !== 'revoked'));
        }
      } catch (cause) {
        if (current) setError(cause instanceof Error ? cause.message : 'Unable to load observation sources.');
      } finally {
        if (current) setLoading(false);
      }
    }

    void loadCatalog();
    return () => { current = false; };
  }, [source.kind, toolService, connectedDevicesService]);

  const groups = tools.filter(tool => tool.provider === 'gaia-framework');
  const functions = groups.flatMap(tool => tool.functions);
  const selectedFunction = functions.find(fn => fn.name === source.functionName);
  const device = devices.find(entry => entry.id === source.deviceId);
  const descriptors = device?.latestConnection?.eventDescriptors ?? device?.eventDescriptors ?? [];
  const events = new Set([...(device?.latestConnection?.supportedEvents ?? device?.supportedEvents ?? []), ...descriptors.map(event => event.event)]);

  return (
    <>
      <Form.Group controlId="watcher-source">
        <Form.Label>Observation source</Form.Label>
        <Form.Select value={source.kind} onChange={event =>
          onChange({ ...source, kind: event.target.value as SourceFields['kind'] })}>
          <option value="tool">Tool function</option>
          <option value="device_event">Connected device event</option>
        </Form.Select>
        {source.kind === 'device_event' && (
          <Form.Text>For device actions such as capturing a snapshot on motion, <Link to="/connected-devices?tab=rules&editRule=new">create a device rule</Link>.</Form.Text>
        )}
      </Form.Group>

      {loading && <Spinner size="sm" role="status" aria-label="Loading sources" />}
      {error && <Alert variant="danger">{error}</Alert>}

      {source.kind === 'tool' ? (
        <>
          <Form.Group controlId="watcher-function">
            <Form.Label>Function</Form.Label>
            <Form.Select value={source.functionName} required onChange={event =>
              onChange({ ...source, functionName: event.target.value, argumentsText: '{}' })}>
              <option value="">Choose a function</option>
              {source.functionName && !selectedFunction && <option>{source.functionName}</option>}
              {groups.map(group => <optgroup key={group.id} label={group.id}>
                {group.functions.map(fn => <option key={fn.name} value={fn.name}>{fn.name}</option>)}
              </optgroup>)}
            </Form.Select>
            {selectedFunction?.description && <Form.Text>{selectedFunction.description}</Form.Text>}
          </Form.Group>
          <WatcherArguments key={source.functionName} schema={selectedFunction?.parameters} text={source.argumentsText}
            change={argumentsText => onChange({ ...source, argumentsText })} />
        </>
      ) : (
        <>
          <Form.Group controlId="watcher-device">
            <Form.Label>Device</Form.Label>
            <Form.Select required value={source.deviceId} onChange={event =>
              onChange({ ...source, deviceId: event.target.value, eventType: '', streamKey: '' })}>
              <option value="">Choose a device</option>
              {source.deviceId && !device && <option>{source.deviceId}</option>}
              {devices.map(entry => <option key={entry.id} value={entry.id}>{entry.label || entry.deviceName || entry.id}</option>)}
            </Form.Select>
          </Form.Group>
          <Form.Group controlId="watcher-event">
            <Form.Label>Advertised event</Form.Label>
            <Form.Select required value={source.eventType} onChange={event =>
              onChange({ ...source, eventType: event.target.value, streamKey: '' })}>
              <option value="">Choose an event</option>
              {source.eventType && !events.has(source.eventType) && <option>{source.eventType}</option>}
              {[...events].map(name => <option key={name} value={name}>{descriptors.find(item => item.event === name)?.label || name}</option>)}
            </Form.Select>
          </Form.Group>
          <Form.Group controlId="watcher-stream">
            <Form.Label>Stream key (optional)</Form.Label>
            <Form.Control value={source.streamKey} onChange={event => onChange({ ...source, streamKey: event.target.value })} />
            <Form.Text>Leave blank for all streams of this event. For example, enter bench to follow only the Pi’s workbench sensor.</Form.Text>
          </Form.Group>
        </>
      )}
    </>
  );
}
