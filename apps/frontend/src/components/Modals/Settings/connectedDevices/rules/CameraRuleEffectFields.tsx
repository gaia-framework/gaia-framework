import { Form } from 'react-bootstrap';
import type { ConnectedDevice } from '@gaia-framework/browser-sdk';
import { getCameraRuleSources, type DeviceRuleEffectFormState } from './deviceRuleForm';

export const CameraRuleEffectFields = ({ effect, devices, triggerDeviceId, onChange }: {
  effect: DeviceRuleEffectFormState;
  devices: ConnectedDevice[];
  triggerDeviceId: string;
  onChange: (changes: Partial<DeviceRuleEffectFormState>) => void;
}) => {
  const sources = getCameraRuleSources(devices, triggerDeviceId, effect);
  const sourceOptions = [...new Map(sources.map(source => [source.sourceId, source])).values()];
  const profiles = [...new Map(sources.filter(source => source.sourceId === effect.sourceId)
    .flatMap(source => source.profiles).map(profile => [profile.id, profile])).values()];
  const prefix = `camera-rule-${effect.id}`;
  return <>
    <Form.Group controlId={`${prefix}-operation`}>
      <Form.Label>Camera operation</Form.Label>
      <Form.Select value={effect.operation} onChange={event => onChange({ operation: event.target.value as DeviceRuleEffectFormState['operation'] })}>
        <option value="start_stream">Start stream</option>
        <option value="start_recording">Start recording</option>
        <option value="analyze_stream">Analyze camera</option>
      </Form.Select>
    </Form.Group>
    <Form.Group controlId={`${prefix}-target`}>
      <Form.Label>Camera target</Form.Label>
      <Form.Select value={effect.targetKind} onChange={event => onChange({ targetKind: event.target.value as DeviceRuleEffectFormState['targetKind'], sourceId: '', profileId: '' })}>
        <option value="event_device">Event device</option>
        <option value="device">Specific device</option>
      </Form.Select>
    </Form.Group>
    {effect.targetKind === 'device' && <Form.Group controlId={`${prefix}-device`}>
      <Form.Label>Camera device</Form.Label>
      <Form.Select value={effect.targetDeviceId} onChange={event => onChange({ targetDeviceId: event.target.value, sourceId: '', profileId: '' })}>
        <option value="">Choose device</option>
        {devices.filter(device => device.status !== 'revoked').map(device => <option key={device.id} value={device.id}>{device.label || device.deviceName || device.id}</option>)}
      </Form.Select>
    </Form.Group>}
    <Form.Group controlId={`${prefix}-source`}>
      <Form.Label>Camera source</Form.Label>
      <Form.Select value={effect.sourceId} onChange={event => onChange({ sourceId: event.target.value, profileId: '' })}>
        <option value="">Choose source</option>
        {effect.sourceId && !sourceOptions.some(source => source.sourceId === effect.sourceId)
          && <option value={effect.sourceId} disabled>{effect.sourceId} (unavailable)</option>}
        {sourceOptions.map(source => <option key={source.sourceId} value={source.sourceId}>{source.label || source.sourceId}</option>)}
      </Form.Select>
    </Form.Group>
    <Form.Group controlId={`${prefix}-profile`}>
      <Form.Label>Camera profile</Form.Label>
      <Form.Select value={effect.profileId} onChange={event => onChange({ profileId: event.target.value })}>
        <option value="">Choose profile</option>
        {effect.profileId && !profiles.some(profile => profile.id === effect.profileId)
          && <option value={effect.profileId} disabled>{effect.profileId} (unavailable)</option>}
        {profiles.map(profile => <option key={profile.id} value={profile.id}>
          {profile.width && profile.height ? `${profile.width}x${profile.height} - ${profile.framesPerSecond ?? '?'} FPS` : profile.id} ({profile.id})
        </option>)}
      </Form.Select>
    </Form.Group>
    <Form.Group controlId={`${prefix}-duration`}>
      <Form.Label>Maximum camera seconds</Form.Label>
      <Form.Control type="number" min={30} max={1800} step={1} value={effect.maximumSeconds} onChange={event => onChange({ maximumSeconds: event.target.value })} />
    </Form.Group>
    {effect.operation === 'analyze_stream' && <>
      <Form.Group controlId={`${prefix}-prompt`}>
        <Form.Label>Camera analysis prompt</Form.Label>
        <Form.Control as="textarea" rows={3} maxLength={8000} value={effect.prompt} onChange={event => onChange({ prompt: event.target.value })} />
      </Form.Group>
      <Form.Group controlId={`${prefix}-frames`}>
        <Form.Label>Analysis frames</Form.Label>
        <Form.Control type="number" min={1} max={5} step={1} value={effect.frameCount} onChange={event => onChange({ frameCount: event.target.value })} />
      </Form.Group>
      <Form.Check id={`${prefix}-retain`} type="switch" label="Keep sampled frames in Media Library" checked={effect.retainEvidence} onChange={event => onChange({ retainEvidence: event.target.checked })} />
    </>}
  </>;
};
