import { Button } from 'react-bootstrap';
import type { ConnectedDevice, ConnectedDeviceEventRule } from '@gaia-framework/browser-sdk';
import { deviceRuleConditionSummary, deviceRuleSummary } from './deviceRuleSummary';
import './DeviceRulesSection.css';

const formatDate = (value?: string | null) => value ? new Date(value).toLocaleString() : 'Not reported';

const getRuleEffectLabel = (type: ConnectedDeviceEventRule['effects'][number]['type']) => {
  if (type === 'invoke_device_action') return 'Device action';
  if (type === 'run_ai') return 'AI run';
  if (type === 'post_message') return 'Message';
  if (type === 'realtime_media') return 'Camera';
  return type === 'notify' ? 'Notify' : type;
};

const getRuleDeviceLabel = (rule: ConnectedDeviceEventRule, devices: ConnectedDevice[]) => {
  if (!rule.deviceId) return 'Any device';
  return devices.find(device => device.id === rule.deviceId)?.label || rule.deviceId;
};

export const DeviceRulesSection = ({ rules, devices, busyId, onCreate, onEdit, onToggle, onDelete }: {
  rules: ConnectedDeviceEventRule[];
  devices: ConnectedDevice[];
  busyId: string | null;
  onCreate: () => void;
  onEdit: (rule: ConnectedDeviceEventRule) => void;
  onToggle: (rule: ConnectedDeviceEventRule) => void;
  onDelete: (rule: ConnectedDeviceEventRule) => void;
}) => (
  <section className="connected-device-rules" aria-label="Device rules">
    <div className="connected-device-rules__header">
      <div>
        <h6>Rules</h6>
        <p>Watch device events, then notify you, post a message, run GAIA, or invoke device actions.</p>
      </div>
      <Button variant="secondary" size="sm" onClick={onCreate}>Create rule</Button>
    </div>
    {rules.length === 0 ? (
      <div className="connected-device-rules__empty">No device rules yet.</div>
    ) : (
      <div className="connected-device-rules__list">
        {rules.map(rule => (
          <div key={rule.id} className="connected-device-rule-row">
            <div className="connected-device-rule-row__main">
              <strong>{rule.name}</strong>
              <p className="connected-device-rule-row__summary">{deviceRuleSummary(rule, devices)}</p>
              <span>{getRuleDeviceLabel(rule, devices)} - {rule.eventType}</span>
              {rule.lastError && <span className="connected-device-rule-row__error">{rule.lastError}</span>}
            </div>
            <div className="connected-device-rule-row__meta">
              <div className="connected-device-rule-row__badges">
                {rule.effects.map((effect, index) => (
                  <span key={effect.id ?? `${rule.id}-${effect.type}-${index}`} className={`connected-device-rule-badge connected-device-rule-badge--${effect.type}`}>
                    {getRuleEffectLabel(effect.type)}{effect.delaySeconds && effect.delaySeconds > 0 ? ` +${effect.delaySeconds}s` : ''}
                  </span>
                ))}
                <span className="connected-device-rule-badge">{rule.enabled ? 'Enabled' : 'Paused'}</span>
              </div>
              <div className="connected-device-rule-row__status">
                <span>{rule.lastAttemptedAt ? `Attempted ${formatDate(rule.lastAttemptedAt)}` : 'Never attempted'}</span>
                <span>{rule.lastTriggeredAt ? `Succeeded ${formatDate(rule.lastTriggeredAt)}` : 'Never succeeded'}</span>
                <span>{rule.attemptCount} {rule.attemptCount === 1 ? 'attempt' : 'attempts'}, {rule.triggerCount} {rule.triggerCount === 1 ? 'success' : 'successes'}</span>
              </div>
            </div>
            <details className="connected-device-rule-row__safeguards">
              <summary>Conditions and safeguards</summary>
              <dl>
                <div><dt>Condition</dt><dd>{deviceRuleConditionSummary(rule.condition)}</dd></div>
                <div><dt>Cooldown</dt><dd>{rule.cooldownSeconds}s</dd></div>
                <div><dt>Failure backoff</dt><dd>{rule.failureBackoffSeconds}s</dd></div>
                <div><dt>Hourly attempt limit</dt><dd>{rule.hourlyAttemptLimit}</dd></div>
              </dl>
            </details>
            <div className="connected-device-rule-row__actions">
              <Button variant="secondary" size="sm" disabled={busyId === rule.id} onClick={() => onToggle(rule)}>
                {rule.enabled ? 'Pause' : 'Enable'}
              </Button>
              <Button variant="secondary" size="sm" disabled={busyId === rule.id} onClick={() => onEdit(rule)}>Edit</Button>
              <Button variant="outline-danger" size="sm" disabled={busyId === rule.id} onClick={() => onDelete(rule)}>Delete</Button>
            </div>
          </div>
        ))}
      </div>
    )}
  </section>
);
