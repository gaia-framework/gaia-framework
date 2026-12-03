import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { FiArrowDown, FiArrowUp } from 'react-icons/fi';
import { CameraRuleEffectFields } from './CameraRuleEffectFields';
import type { ConnectedDevice, DeviceActionParameterDescriptor } from '@gaia-framework/browser-sdk';
import type { DeviceRuleEventTypeOption } from './deviceRuleEvents';
import {
  hasStructuredConditionValue,
  DEVICE_ACTION_RULE_DEFAULT_COOLDOWN_SECONDS,
  CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT,
  NOTIFY_RULE_DEFAULT_COOLDOWN_SECONDS,
  defaultEffectForm,
  findActionDescriptor,
  getDefaultParameterValue,
  getDefaultParameterValues,
  getKnownActionOptions,
  recommendedCooldownForEffects,
  type DeviceRuleEffectFormState,
  type DeviceRuleFormState,
} from './deviceRuleForm';
import './DeviceRuleDialog.css';

const CUSTOM_EVENT_TYPE_VALUE = '__custom_event_type__';
const CUSTOM_ACTION_VALUE = '__custom_action__';
const conditionValueExamples = {
  payload_equals: 'motion',
  payload_equals_json: '{"motion":true}',
  number_greater_than: '70',
  number_less_than: '70',
};

const getDeviceDisplayName = (device: ConnectedDevice) =>
  device.label || device.deviceName || 'Connected device';

const getEffectLabel = (type: DeviceRuleEffectFormState['type']) => {
  if (type === 'post_message') return 'Post message';
  if (type === 'run_ai') return 'Run GAIA';
  if (type === 'invoke_device_action') return 'Device action';
  if (type === 'realtime_media') return 'Camera';
  return type === 'notify' ? 'Notification' : `Unsupported effect (${type})`;
};

const getEffectTitle = (effect: DeviceRuleEffectFormState) =>
  effect.label.trim() || getEffectLabel(effect.type);

const getDeviceActionTargetText = (devices: ConnectedDevice[], effect: DeviceRuleEffectFormState) => {
  if (effect.targetKind === 'event_device') return 'event device';
  const target = devices.find(device => device.id === effect.targetDeviceId);
  return target ? getDeviceDisplayName(target) : 'selected device';
};

const getEffectPreview = (
  effect: DeviceRuleEffectFormState,
  devices: ConnectedDevice[],
  actionDescriptor?: ReturnType<typeof findActionDescriptor>,
) => {
  if (effect.type === 'realtime_media') {
    const operation = { start_stream: 'Start stream', start_recording: 'Start recording', analyze_stream: 'Analyze camera' }[effect.operation];
    return `${operation || 'Camera'} - ${effect.sourceId || 'No source'} - ${effect.profileId || 'No profile'} - ${effect.maximumSeconds}s`;
  }
  if (effect.type === 'invoke_device_action') {
    const action = actionDescriptor?.label || effect.action.trim() || 'Choose an action';
    const parameters = actionDescriptor?.parameters
      ?.filter(parameter => !parameter.advanced)
      .map(parameter => {
        const rawValue = effect.parameterValues[parameter.name];
        const value = rawValue === undefined || rawValue === '' ? parameter.defaultValue : rawValue;
        return value === undefined || value === '' ? null : `${parameter.label.toLowerCase()} ${value}${parameter.unit ?? ''}`;
      })
      .filter(Boolean)
      .join(', ');
    const target = getDeviceActionTargetText(devices, effect);
    return `Run ${action}${parameters ? ` with ${parameters}` : ''} on ${target}.`;
  }
  if (effect.type === 'run_ai') return 'Run GAIA in a dedicated conversation.';
  if (effect.type === 'post_message') return 'Post message to a dedicated conversation.';
  return effect.message.trim() ? `Send notification: ${effect.message.trim()}` : 'Send a notification.';
};

const updateEffect = (
  onChange: Dispatch<SetStateAction<DeviceRuleFormState>>,
  effectId: string,
  updater: (effect: DeviceRuleEffectFormState) => DeviceRuleEffectFormState,
) => {
  onChange(current => ({
    ...current,
    effects: current.effects.map(effect => effect.id === effectId ? updater(effect) : effect),
  }));
};

export const DeviceRuleDialog = ({ open, theme, devices, eventTypeOptions, form, error, busy, onChange, onCancel, onSave }: {
  open: boolean;
  theme: 'dark' | 'light';
  devices: ConnectedDevice[];
  eventTypeOptions: DeviceRuleEventTypeOption[];
  form: DeviceRuleFormState;
  error: string | null;
  busy: boolean;
  onChange: Dispatch<SetStateAction<DeviceRuleFormState>>;
  onCancel: () => void;
  onSave: () => void;
}) => {
  const [editingEffectId, setEditingEffectId] = useState<string | null>(null);
  const initializedEffectEditorRef = useRef(false);
  const scopedEventTypeOptions = eventTypeOptions.filter(option =>
    !form.deviceId || option.deviceIds.size === 0 || option.deviceIds.has(form.deviceId),
);

const getParameterValue = (effect: DeviceRuleEffectFormState, parameter: DeviceActionParameterDescriptor) =>
  effect.parameterValues[parameter.name] ?? getDefaultParameterValue(parameter);

const renderParameterInput = (
  effect: DeviceRuleEffectFormState,
  parameter: DeviceActionParameterDescriptor,
  onChange: Dispatch<SetStateAction<DeviceRuleFormState>>,
) => {
  const value = getParameterValue(effect, parameter);
  const updateValue = (nextValue: string) => updateEffect(onChange, effect.id, current => ({
    ...current,
    parameterValues: {
      ...current.parameterValues,
      [parameter.name]: nextValue,
    },
  }));

  if (parameter.type === 'boolean') {
    return (
      <Form.Check
        key={parameter.name}
        className={parameter.advanced ? 'connected-device-rule-parameter--advanced' : undefined}
        type="switch"
        id={`connected-device-rule-effect-parameter-${effect.id}-${parameter.name}`}
        label={parameter.label}
        checked={value === 'true'}
        onChange={event => updateValue(String(event.target.checked))}
      />
    );
  }

  if (parameter.type === 'enum') {
    return (
      <Form.Group key={parameter.name} controlId={`connected-device-rule-effect-parameter-${effect.id}-${parameter.name}`} className={parameter.advanced ? 'connected-device-rule-parameter--advanced' : undefined}>
        <Form.Label>{parameter.label}{parameter.required ? ' *' : ''}</Form.Label>
        <Form.Select value={value} onChange={event => updateValue(event.target.value)}>
          <option value="">{parameter.required ? 'Choose value' : 'Default'}</option>
          {(parameter.options ?? []).map(option => (
            <option key={String(option.value)} value={String(option.value)}>{option.label}</option>
          ))}
        </Form.Select>
        {parameter.description && <Form.Text>{parameter.description}</Form.Text>}
      </Form.Group>
    );
  }

  return (
    <Form.Group key={parameter.name} controlId={`connected-device-rule-effect-parameter-${effect.id}-${parameter.name}`} className={parameter.advanced ? 'connected-device-rule-parameter--advanced' : undefined}>
      <Form.Label>{parameter.label}{parameter.required ? ' *' : ''}</Form.Label>
      <Form.Control
        type={parameter.type === 'number' || parameter.type === 'integer' ? 'number' : 'text'}
        min={parameter.min}
        max={parameter.max}
        step={parameter.step}
        value={value}
        onChange={event => updateValue(event.target.value)}
      />
      {(parameter.description || parameter.unit) && (
        <Form.Text>{parameter.description || ''}{parameter.unit ? ` Unit: ${parameter.unit}.` : ''}</Form.Text>
      )}
    </Form.Group>
  );
};
  const selectedKnownEventType = scopedEventTypeOptions.some(option => option.value === form.eventType);
  const eventTypeSelectValue = selectedKnownEventType ? form.eventType : CUSTOM_EVENT_TYPE_VALUE;

  useEffect(() => {
    if (!open) {
      initializedEffectEditorRef.current = false;
      setEditingEffectId(null);
      return;
    }

    if (!initializedEffectEditorRef.current) {
      initializedEffectEditorRef.current = true;
      setEditingEffectId(form.id ? null : form.effects[0]?.id ?? null);
    }
  }, [form.effects, form.id, open]);

  useEffect(() => {
    setEditingEffectId(current => (
      current && !form.effects.some(effect => effect.id === current) ? null : current
    ));
  }, [form.effects]);

  const addEffect = (type: DeviceRuleEffectFormState['type']) => {
    const effect = defaultEffectForm(type);
    onChange(current => {
      const effects = [...current.effects, effect];
      return {
        ...current,
        effects,
        cooldownSeconds: current.cooldownSeconds === NOTIFY_RULE_DEFAULT_COOLDOWN_SECONDS
          ? recommendedCooldownForEffects(effects)
          : current.cooldownSeconds,
      };
    });
    setEditingEffectId(effect.id);
  };

  const removeEffect = (id: string) => {
    onChange(current => {
      const effects = current.effects.filter(effect => effect.id !== id);
      const removedLastDeviceAction = current.effects.some(effect => effect.type === 'invoke_device_action')
        && !effects.some(effect => effect.type === 'invoke_device_action')
        && current.cooldownSeconds === DEVICE_ACTION_RULE_DEFAULT_COOLDOWN_SECONDS;
      return {
        ...current,
        effects,
        cooldownSeconds: removedLastDeviceAction
          ? recommendedCooldownForEffects(effects)
          : current.cooldownSeconds,
      };
    });
    setEditingEffectId(current => current === id ? null : current);
  };

  const moveEffect = (index: number, direction: -1 | 1) => {
    onChange(current => {
      const effects = [...current.effects];
      const destination = index + direction;
      if (destination < 0 || destination >= effects.length) return current;
      [effects[index], effects[destination]] = [effects[destination], effects[index]];
      return { ...current, effects };
    });
  };

  return (
    <Modal
      show={open}
      onHide={busy ? undefined : onCancel}
      aria-labelledby="connected-device-rule-title"
      centered
      className={`connected-devices-confirm-modal connected-device-rule-modal ${theme}`}
      backdropClassName="connected-device-rule-backdrop"
      contentClassName="connected-devices-confirm-modal__content connected-device-rule-dialog"
    >
      <Modal.Header closeButton={!busy}>
        <Modal.Title id="connected-device-rule-title">{form.id ? 'Edit device rule' : 'Create device rule'}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {error && <Alert variant="danger">{error}</Alert>}
        <Form className="connected-device-rule-form">
          <section className="connected-device-rule-form__section connected-device-rule-builder-section">
            <div className="connected-device-rule-builder-section__intro">
              <h6>Trigger</h6>
              <p>Name the rule and choose the device event that starts it.</p>
            </div>
            <div className="connected-device-rule-form__grid">
              <Form.Group controlId="connected-device-rule-name">
                <Form.Label>Name</Form.Label>
                <Form.Control
                  value={form.name}
                  onChange={event => onChange(current => ({ ...current, name: event.target.value }))}
                  placeholder="Motion alert"
                />
              </Form.Group>
              <Form.Group controlId="connected-device-rule-device">
                <Form.Label>Device</Form.Label>
                <Form.Select
                  value={form.deviceId}
                  onChange={event => onChange(current => ({ ...current, deviceId: event.target.value }))}
                >
                  <option value="">Any device</option>
                  {devices.filter(device => device.status !== 'revoked').map(device => (
                    <option key={device.id} value={device.id}>{getDeviceDisplayName(device)}</option>
                  ))}
                </Form.Select>
              </Form.Group>
              <Form.Group controlId="connected-device-rule-event">
                <Form.Label>Event type</Form.Label>
                <Form.Select
                  value={eventTypeSelectValue}
                  onChange={event => onChange(current => ({
                    ...current,
                    eventType: event.target.value === CUSTOM_EVENT_TYPE_VALUE ? '' : event.target.value,
                  }))}
                >
                  <option value="" disabled>Choose an event</option>
                  {scopedEventTypeOptions.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                  <option value={CUSTOM_EVENT_TYPE_VALUE}>Custom event type</option>
                </Form.Select>
                {eventTypeSelectValue === CUSTOM_EVENT_TYPE_VALUE && (
                  <Form.Control
                    className="connected-device-rule-form__custom-event"
                    value={form.eventType}
                    onChange={event => onChange(current => ({ ...current, eventType: event.target.value }))}
                    placeholder="sensor.motion.detected"
                  />
                )}
              </Form.Group>
              <Form.Group controlId="connected-device-rule-condition">
                <Form.Label>Condition</Form.Label>
                <Form.Select
                  value={form.conditionMode}
                  onChange={event => onChange(current => ({ ...current, conditionMode: event.target.value as DeviceRuleFormState['conditionMode'] }))}
                >
                  <option value="none">No extra condition</option>
                  {form.originalCondition && <option value="preserved">Keep existing condition</option>}
                  <option value="payload_equals">Payload equals</option>
                  {hasStructuredConditionValue(form.originalCondition) && <option value="payload_equals_json">Payload equals (JSON)</option>}
                  <option value="number_greater_than">Number greater than</option>
                  <option value="number_less_than">Number less than</option>
                </Form.Select>
              </Form.Group>
              {form.conditionMode !== 'none' && form.conditionMode !== 'preserved' && (
                <>
                  <Form.Group controlId="connected-device-rule-condition-path">
                    <Form.Label>Payload path</Form.Label>
                    <Form.Control
                      value={form.conditionPath}
                      onChange={event => onChange(current => ({ ...current, conditionPath: event.target.value }))}
                      placeholder="celsius"
                    />
                  </Form.Group>
                  <Form.Group controlId="connected-device-rule-condition-value">
                    <Form.Label>Value</Form.Label>
                    <Form.Control
                      value={form.conditionValue}
                      onChange={event => onChange(current => ({ ...current, conditionValue: event.target.value }))}
                      placeholder={conditionValueExamples[form.conditionMode]}
                    />
                  </Form.Group>
                </>
              )}
            </div>
          </section>

          <section className="connected-device-rule-form__section connected-device-rule-builder-section">
            <div className="connected-device-rule-form__section-header">
              <div className="connected-device-rule-builder-section__intro">
                <h6>Actions</h6>
                <p>Runs top to bottom when the trigger matches.</p>
                <Form.Select
                  aria-label="Add effect"
                  className="connected-device-rule-add-effect"
                  value=""
                  onChange={event => {
                    if (event.target.value) addEffect(event.target.value as DeviceRuleEffectFormState['type']);
                    event.target.value = '';
                  }}
                >
                  <option value="">Add effect...</option>
                  <option value="notify">Notification</option>
                  <option value="post_message">Post message</option>
                  <option value="run_ai">Run GAIA</option>
                  <option value="invoke_device_action">Device action</option>
                  <option value="realtime_media">Camera</option>
                </Form.Select>
              </div>
            </div>
            <div className="connected-device-rule-effects">
              {form.effects.map((effect, index) => {
                const actionOptions = getKnownActionOptions(devices, form.deviceId, effect);
                const selectedKnownAction = actionOptions.some(option => option.value === effect.action);
                const actionSelectValue = selectedKnownAction ? effect.action : CUSTOM_ACTION_VALUE;
                const actionDescriptor = findActionDescriptor(devices, form.deviceId, effect);
                const normalParameters = actionDescriptor?.parameters?.filter(parameter => !parameter.advanced) ?? [];
                const advancedParameters = actionDescriptor?.parameters?.filter(parameter => parameter.advanced) ?? [];
                const showNoParameterMetadata = effect.type === 'invoke_device_action'
                  && Boolean(effect.action.trim())
                  && !actionDescriptor;
                const isEditing = editingEffectId === effect.id;
                return (
                  <div className={`connected-device-rule-effect${isEditing ? ' connected-device-rule-effect--editing' : ''}`} key={effect.id}>
                    <div className="connected-device-rule-effect__header">
                      <div className="connected-device-rule-effect__summary">
                        <strong className="connected-device-rule-effect__title">{index + 1}. {getEffectTitle(effect)}</strong>
                        <div className="connected-device-rule-effect__summary-body">
                          <div className="connected-device-rule-effect__badges">
                            <span>{effect.required ? 'Stops on failure' : 'Continues on failure'}</span>
                            <span>{effect.enabled ? 'Enabled' : 'Disabled'}</span>
                            {effect.delayEnabled && effect.delaySeconds.trim() && <span>Delay {effect.delaySeconds}s</span>}
                          </div>
                          <p className="connected-device-rule-effect__preview">
                            {getEffectPreview(effect, devices, actionDescriptor)}
                          </p>
                        </div>
                      </div>
                      <div className="connected-device-rule-effect__header-actions">
                        <Button size="sm" variant="outline-secondary" title="Move effect up" aria-label={`Move effect ${index + 1} up`} disabled={busy || index === 0} onClick={() => moveEffect(index, -1)}><FiArrowUp /></Button>
                        <Button size="sm" variant="outline-secondary" title="Move effect down" aria-label={`Move effect ${index + 1} down`} disabled={busy || index === form.effects.length - 1} onClick={() => moveEffect(index, 1)}><FiArrowDown /></Button>
                        <Form.Check
                          type="switch"
                          id={`connected-device-rule-effect-enabled-${effect.id}`}
                          aria-label={`${getEffectTitle(effect)} enabled`}
                          checked={effect.enabled}
                          onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, enabled: event.target.checked }))}
                        />
                        <Button
                          variant={isEditing ? 'secondary' : 'outline-secondary'}
                          size="sm"
                          onClick={() => setEditingEffectId(isEditing ? null : effect.id)}
                        >
                          {isEditing ? 'Done' : 'Edit'}
                        </Button>
                        <Button variant="outline-danger" size="sm" disabled={form.effects.length === 1} onClick={() => removeEffect(effect.id)}>Remove</Button>
                      </div>
                    </div>
                    {isEditing && <div className="connected-device-rule-form__grid connected-device-rule-effect__editor">
                      <Form.Group controlId={`connected-device-rule-effect-type-${effect.id}`}>
                        <Form.Label>Effect type</Form.Label>
                        <Form.Select
                          value={effect.type}
                          onChange={event => {
                            const nextType = event.target.value as DeviceRuleEffectFormState['type'];
                            onChange(current => {
                              const effects = current.effects.map(candidate =>
                                candidate.id === effect.id ? { ...defaultEffectForm(nextType), id: candidate.id } : candidate,
                              );
                              const shouldUseDeviceActionDefault = nextType === 'invoke_device_action'
                                && current.cooldownSeconds === NOTIFY_RULE_DEFAULT_COOLDOWN_SECONDS;
                              const shouldRestoreNotifyDefault = current.effects.some(candidate => candidate.type === 'invoke_device_action')
                                && !effects.some(candidate => candidate.type === 'invoke_device_action')
                                && current.cooldownSeconds === DEVICE_ACTION_RULE_DEFAULT_COOLDOWN_SECONDS;
                              return {
                                ...current,
                                effects,
                                cooldownSeconds: shouldUseDeviceActionDefault || shouldRestoreNotifyDefault
                                  ? recommendedCooldownForEffects(effects)
                                  : current.cooldownSeconds,
                              };
                            });
                          }}
                        >
                          <option value="notify">Notification</option>
                          <option value="post_message">Post message</option>
                          <option value="run_ai">Run GAIA</option>
                          <option value="invoke_device_action">Device action</option>
                          <option value="realtime_media">Camera</option>
                        </Form.Select>
                      </Form.Group>
                      <div className="connected-device-rule-delay-controls">
                        <Form.Check
                          type="switch"
                          id={`connected-device-rule-effect-delay-enabled-${effect.id}`}
                          label="Delay before running"
                          checked={effect.delayEnabled}
                          onChange={event => updateEffect(onChange, effect.id, current => ({
                            ...current,
                            delayEnabled: event.target.checked,
                            delaySeconds: event.target.checked ? current.delaySeconds : '',
                          }))}
                        />
                        {effect.delayEnabled && (
                          <Form.Group controlId={`connected-device-rule-effect-delay-${effect.id}`}>
                            <Form.Label>Delay seconds</Form.Label>
                            <Form.Control
                              type="number"
                              min={1}
                              max={300}
                              value={effect.delaySeconds}
                              onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, delaySeconds: event.target.value }))}
                              placeholder="4"
                            />
                            <Form.Text>Optional. Leave off for immediate execution.</Form.Text>
                          </Form.Group>
                        )}
                      </div>
                      {(effect.type === 'post_message' || effect.type === 'run_ai') && (
                        <Form.Check
                          type="switch"
                          id={`connected-device-rule-effect-notify-${effect.id}`}
                          label={effect.type === 'run_ai' ? 'Notify on completion' : 'Send notification'}
                          checked={effect.notify}
                          onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, notify: event.target.checked }))}
                        />
                      )}
                      {effect.type === 'realtime_media' && (
                        <CameraRuleEffectFields effect={effect} devices={devices} triggerDeviceId={form.deviceId}
                          onChange={changes => updateEffect(onChange, effect.id, current => ({ ...current, ...changes }))} />
                      )}
                      {(effect.type === 'notify' || effect.type === 'post_message' || effect.type === 'run_ai') && (
                        <Form.Group controlId={`connected-device-rule-effect-delivery-${effect.id}`}>
                          <Form.Label>Delivery</Form.Label>
                          <Form.Select
                            value={effect.delivery}
                            onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, delivery: event.target.value as DeviceRuleEffectFormState['delivery'] }))}
                          >
                            {effect.type === 'notify' && <option value="notification_only">Notification only</option>}
                            <option value="dedicated_conversation">Dedicated conversation</option>
                            {effect.originalEffect && 'delivery' in effect.originalEffect && effect.originalEffect.delivery === 'origin_conversation' &&
                              <option value="origin_conversation">Original conversation</option>}
                          </Form.Select>
                        </Form.Group>
                      )}
                      {(effect.type === 'notify' || effect.type === 'post_message' || effect.type === 'run_ai') && (
                        <Form.Group controlId={`connected-device-rule-effect-message-${effect.id}`}>
                          <Form.Label>{effect.type === 'run_ai' ? 'Event message' : 'Message'}</Form.Label>
                          <Form.Control
                            as="textarea"
                            rows={2}
                            value={effect.message}
                            onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, message: event.target.value }))}
                            placeholder="Motion was detected on the workbench."
                          />
                          {effect.type === 'run_ai' && (
                            <Form.Text>This is the event context GAIA receives before following the AI instructions.</Form.Text>
                          )}
                        </Form.Group>
                      )}
                      {effect.type === 'run_ai' && (
                        <Form.Group controlId={`connected-device-rule-effect-instructions-${effect.id}`}>
                          <Form.Label>AI instructions</Form.Label>
                          <Form.Control
                            as="textarea"
                            rows={3}
                            value={effect.instructions}
                            onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, instructions: event.target.value }))}
                            placeholder="Tell me what happened and whether I should check the room."
                          />
                        </Form.Group>
                      )}
                      {(effect.type === 'post_message' || effect.type === 'run_ai') && (
                        <Form.Check
                          type="switch"
                          id={`connected-device-rule-effect-media-${effect.id}`}
                          label="Include triggering event media"
                          checked={effect.includeEventMedia}
                          onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, includeEventMedia: event.target.checked }))}
                        />
                      )}
                      {effect.type === 'invoke_device_action' && (
                        <>
                          <Form.Group controlId={`connected-device-rule-effect-target-${effect.id}`}>
                            <Form.Label>Target</Form.Label>
                            <Form.Select
                              value={effect.targetKind}
                              onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, targetKind: event.target.value as DeviceRuleEffectFormState['targetKind'] }))}
                            >
                              <option value="event_device">Event device</option>
                              <option value="device">Specific device</option>
                            </Form.Select>
                          </Form.Group>
                          {effect.targetKind === 'device' && (
                            <Form.Group controlId={`connected-device-rule-effect-target-device-${effect.id}`}>
                              <Form.Label>Target device</Form.Label>
                              <Form.Select
                                value={effect.targetDeviceId}
                                onChange={event => updateEffect(onChange, effect.id, current => ({
                                  ...current,
                                  targetDeviceId: event.target.value,
                                  parameterValues: {},
                                }))}
                              >
                                <option value="">Choose device</option>
                                {devices.filter(device => device.status !== 'revoked').map(device => (
                                  <option key={device.id} value={device.id}>{getDeviceDisplayName(device)}</option>
                                ))}
                              </Form.Select>
                            </Form.Group>
                          )}
                          <Form.Group controlId={`connected-device-rule-effect-action-${effect.id}`}>
                            <Form.Label>Action</Form.Label>
                            <Form.Select
                              value={actionSelectValue}
                              onChange={event => updateEffect(onChange, effect.id, current => ({
                                ...current,
                                action: event.target.value === CUSTOM_ACTION_VALUE ? '' : event.target.value,
                                parameterValues: getDefaultParameterValues(
                                  event.target.value === CUSTOM_ACTION_VALUE
                                    ? undefined
                                    : findActionDescriptor(devices, form.deviceId, { ...current, action: event.target.value })?.parameters,
                                ),
                              }))}
                            >
                              <option value="" disabled>Choose action</option>
                              {actionOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                              <option value={CUSTOM_ACTION_VALUE}>Custom action</option>
                            </Form.Select>
                            {actionSelectValue === CUSTOM_ACTION_VALUE && (
                              <Form.Control
                                className="connected-device-rule-form__custom-event"
                                value={effect.action}
                                onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, action: event.target.value }))}
                                placeholder="lights_turn_on"
                              />
                            )}
                          </Form.Group>
                          {normalParameters.length > 0 && (
                            <div className="connected-device-rule-parameters">
                              <div className="connected-device-rule-parameters__title">Action inputs</div>
                              <div className="connected-device-rule-form__grid">
                                {normalParameters.map(parameter => renderParameterInput(effect, parameter, onChange))}
                              </div>
                            </div>
                          )}
                          {advancedParameters.length > 0 && (
                            <details className="connected-device-rule-effect__advanced">
                              <summary>Advanced action inputs</summary>
                              <div className="connected-device-rule-form__grid">
                                {advancedParameters.map(parameter => renderParameterInput(effect, parameter, onChange))}
                              </div>
                            </details>
                          )}
                          {showNoParameterMetadata && (
                            <Alert className="connected-device-rule-effect__metadata-alert" variant="secondary">
                              GAIA can only configure action inputs when the device advertises parameter metadata.
                              {effect.originalPayload !== undefined && effect.action === effect.originalAction
                                ? ' The existing payload will be preserved.' : ' This action will be sent without a payload.'}
                            </Alert>
                          )}
                        </>
                      )}
                      <details className="connected-device-rule-effect__advanced connected-device-rule-effect__advanced--behavior">
                        <summary>Advanced effect settings</summary>
                        <div className="connected-device-rule-form__grid">
                          <Form.Group controlId={`connected-device-rule-effect-required-${effect.id}`}>
                            <Form.Label>If this fails</Form.Label>
                            <Form.Select
                              value={effect.required ? 'required' : 'optional'}
                              onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, required: event.target.value === 'required' }))}
                            >
                              <option value="required">Stop rule</option>
                              <option value="optional">Continue rule</option>
                            </Form.Select>
                          </Form.Group>
                          <Form.Group controlId={`connected-device-rule-effect-label-${effect.id}`}>
                            <Form.Label>Effect label</Form.Label>
                            <Form.Control
                              value={effect.label}
                              onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, label: event.target.value }))}
                              placeholder="Optional"
                            />
                          </Form.Group>
                          {effect.type === 'invoke_device_action' && (
                            <Form.Group controlId={`connected-device-rule-effect-permission-${effect.id}`}>
                              <Form.Label>Permission</Form.Label>
                              <Form.Select
                                value={effect.requiredPermission}
                                onChange={event => updateEffect(onChange, effect.id, current => ({ ...current, requiredPermission: event.target.value as DeviceRuleEffectFormState['requiredPermission'] }))}
                              >
                                <option value="read">Read</option>
                                <option value="write">Write</option>
                                <option value="shell">Shell</option>
                                <option value="gui">GUI</option>
                              </Form.Select>
                            </Form.Group>
                          )}
                        </div>
                      </details>
                    </div>}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="connected-device-rule-form__section connected-device-rule-builder-section connected-device-rule-safety">
            <div className="connected-device-rule-builder-section__intro connected-device-rule-safety__header">
              <h6>Safety limits</h6>
              <p>Cooldown {form.cooldownSeconds}s | failure backoff {form.failureBackoffSeconds}s | {form.hourlyAttemptLimit} attempts/hr.</p>
            </div>
            <div className="connected-device-rule-form__grid">
              <Form.Group controlId="connected-device-rule-cooldown">
                <Form.Label>Cooldown seconds</Form.Label>
                <Form.Control
                  type="number"
                  min={form.effects.some(effect => effect.type === 'run_ai' || effect.type === 'realtime_media') ? 30 : form.effects.some(effect => effect.type === 'invoke_device_action') ? 5 : 0}
                  value={form.cooldownSeconds}
                  onChange={event => onChange(current => ({ ...current, cooldownSeconds: Number(event.target.value) }))}
                />
              </Form.Group>
              <Form.Group controlId="connected-device-rule-failure-backoff">
                <Form.Label>Failure backoff seconds</Form.Label>
                <Form.Control
                  type="number"
                  min={form.effects.some(effect => effect.type === 'run_ai' || effect.type === 'realtime_media') ? 60 : 0}
                  max={86400}
                  value={form.failureBackoffSeconds}
                  onChange={event => onChange(current => ({ ...current, failureBackoffSeconds: Number(event.target.value) }))}
                />
                <Form.Text>Suppresses rapid retries after delivery errors.</Form.Text>
              </Form.Group>
              <Form.Group controlId="connected-device-rule-hourly-attempt-limit">
                <Form.Label>Hourly attempt limit</Form.Label>
                <Form.Control
                  type="number"
                  min={1}
                  max={CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT}
                  value={form.hourlyAttemptLimit}
                  onChange={event => onChange(current => ({ ...current, hourlyAttemptLimit: Number(event.target.value) }))}
                />
                <Form.Text>Counts successful and failed delivery attempts.</Form.Text>
              </Form.Group>
              <Form.Check
                type="switch"
                id="connected-device-rule-enabled"
                label="Rule enabled"
                checked={form.enabled}
                onChange={event => onChange(current => ({ ...current, enabled: event.target.checked }))}
              />
            </div>
          </section>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={onSave}>
          {busy && <Spinner size="sm" />}
          <span>{form.id ? 'Save rule' : 'Create rule'}</span>
        </Button>
      </Modal.Footer>
    </Modal>
  );
};
