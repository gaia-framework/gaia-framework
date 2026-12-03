import type { ConnectedDevice, ConnectedDeviceEventRuleCondition, ConnectedDeviceEventRuleEffect, DeviceActionDescriptor, DeviceActionParameterDescriptor } from '@gaia-framework/browser-sdk';

export type DeviceRuleEffectFormState = {
  id: string;
  type: ConnectedDeviceEventRuleEffect['type'];
  enabled: boolean;
  required: boolean;
  delayEnabled: boolean;
  delaySeconds: string;
  label: string;
  delivery: 'notification_only' | 'dedicated_conversation' | 'origin_conversation';
  title: string;
  message: string;
  instructions: string;
  includeEventMedia: boolean;
  targetKind: 'event_device' | 'device';
  targetDeviceId: string;
  action: string;
  parameterValues: Record<string, string>;
  originalAction: string;
  originalPayload?: unknown;
  requiredPermission: 'read' | 'write' | 'shell' | 'gui';
  timeoutMs: string;
  originalEffect?: ConnectedDeviceEventRuleEffect;
  notify: boolean;
  operation: 'start_stream' | 'start_recording' | 'analyze_stream';
  sourceId: string;
  profileId: string;
  maximumSeconds: string;
  prompt: string;
  frameCount: string;
  retainEvidence: boolean;
};

export type DeviceRuleFormState = {
  id?: string;
  name: string;
  deviceId: string;
  eventType: string;
  conditionMode: 'none' | 'payload_equals' | 'payload_equals_json' | 'number_greater_than' | 'number_less_than' | 'preserved';
  originalCondition?: ConnectedDeviceEventRuleCondition | null;
  conditionPath: string;
  conditionValue: string;
  effects: DeviceRuleEffectFormState[];
  cooldownSeconds: number;
  failureBackoffSeconds: number;
  hourlyAttemptLimit: number;
  enabled: boolean;
};

export const createEffectId = () =>
  `effect_${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;

export function hasStructuredConditionValue(condition: ConnectedDeviceEventRuleCondition | null | undefined) {
  return condition?.operator === 'payload_equals' && condition.value !== null && typeof condition.value === 'object';
}

export function conditionFormMode(condition: ConnectedDeviceEventRuleCondition | null | undefined): DeviceRuleFormState['conditionMode'] {
  if (!condition) return 'none';
  if (hasStructuredConditionValue(condition)) return 'payload_equals_json';
  switch (condition.operator) {
    case 'payload_equals':
    case 'number_greater_than':
    case 'number_less_than':
      return condition.operator;
    default:
      return 'preserved';
  }
}

export function conditionValueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function parseConditionJson(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Enter a valid JSON object or array for this condition.');
  }
  if (value === null || typeof value !== 'object') {
    throw new Error('Enter a JSON object or array, or choose Payload equals for text.');
  }
  return value;
}

export const NOTIFY_RULE_DEFAULT_COOLDOWN_SECONDS = 300;
export const DEVICE_ACTION_RULE_DEFAULT_COOLDOWN_SECONDS = 5;
export const CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT = 10_000;

export const recommendedCooldownForEffects = (effects: Pick<DeviceRuleEffectFormState, 'type'>[]) =>
  effects.some(effect => effect.type === 'run_ai' || effect.type === 'realtime_media')
    ? NOTIFY_RULE_DEFAULT_COOLDOWN_SECONDS
    : effects.some(effect => effect.type === 'invoke_device_action')
    ? DEVICE_ACTION_RULE_DEFAULT_COOLDOWN_SECONDS
    : NOTIFY_RULE_DEFAULT_COOLDOWN_SECONDS;

export const defaultEffectForm = (type: DeviceRuleEffectFormState['type'] = 'notify'): DeviceRuleEffectFormState => ({
  id: createEffectId(),
  type,
  enabled: true,
  required: true,
  delayEnabled: false,
  delaySeconds: '',
  label: '',
  delivery: type === 'notify' ? 'notification_only' : 'dedicated_conversation',
  title: '',
  message: '',
  instructions: '',
  includeEventMedia: false,
  targetKind: 'event_device',
  targetDeviceId: '',
  action: '',
  parameterValues: {},
  originalAction: '',
  originalPayload: undefined,
  requiredPermission: 'write',
  timeoutMs: '',
  notify: true,
  operation: 'start_stream',
  sourceId: '',
  profileId: '',
  maximumSeconds: '300',
  prompt: '',
  frameCount: '1',
  retainEvidence: false,
});

export const defaultRuleForm = (deviceId = '', eventType = ''): DeviceRuleFormState => ({
  name: '',
  deviceId,
  eventType,
  conditionMode: 'none',
  conditionPath: '',
  conditionValue: '',
  effects: [defaultEffectForm('notify')],
  cooldownSeconds: NOTIFY_RULE_DEFAULT_COOLDOWN_SECONDS,
  failureBackoffSeconds: 60,
  hourlyAttemptLimit: 12,
  enabled: true,
});

export const effectToForm = (effect: ConnectedDeviceEventRuleEffect): DeviceRuleEffectFormState => {
  const effectPayload = 'payload' in effect ? effect.payload : undefined;
  const base: DeviceRuleEffectFormState = {
    ...defaultEffectForm(effect.type),
    originalEffect: effect,
    id: effect.id || createEffectId(),
    type: effect.type,
    enabled: effect.enabled !== false,
    required: effect.required !== false,
    delayEnabled: Boolean(effect.delaySeconds && effect.delaySeconds > 0),
    delaySeconds: effect.delaySeconds && effect.delaySeconds > 0 ? String(effect.delaySeconds) : '',
    label: effect.label || '',
    delivery: 'delivery' in effect && effect.delivery ? effect.delivery : defaultEffectForm(effect.type).delivery,
    title: 'title' in effect ? effect.title || '' : '',
    message: 'message' in effect ? effect.message || '' : '',
    instructions: '',
    includeEventMedia: 'includeEventMedia' in effect ? effect.includeEventMedia === true : false,
    targetKind: 'event_device' as const,
    targetDeviceId: '',
    action: '',
    parameterValues: {},
    originalAction: '',
    originalPayload: undefined,
    requiredPermission: 'write' as const,
    timeoutMs: '',
  };

  if (effect.type === 'run_ai') {
    return { ...base, instructions: effect.instructions || '', notify: effect.notifyOnCompletion !== false };
  }
  if (effect.type === 'post_message') {
    return { ...base, notify: effect.notify !== false };
  }
  if (effect.type === 'realtime_media') {
    return {
      ...base,
      targetKind: effect.target?.kind === 'device' ? 'device' : 'event_device',
      targetDeviceId: effect.target?.kind === 'device' ? effect.target.deviceId : '',
      operation: effect.operation,
      sourceId: effect.sourceId,
      profileId: effect.profileId,
      maximumSeconds: String(effect.maximumSeconds ?? 300),
      prompt: effect.prompt ?? '',
      frameCount: String(effect.frameCount ?? 1),
      retainEvidence: effect.retainEvidence === true,
    };
  }
  if (effect.type === 'invoke_device_action') {
    return {
      ...base,
      delivery: 'notification_only',
      targetKind: effect.target?.kind === 'device' ? 'device' : 'event_device',
      targetDeviceId: effect.target?.kind === 'device' ? effect.target.deviceId : '',
      action: effect.action,
      parameterValues: payloadToParameterValues(effectPayload),
      originalAction: effect.action,
      originalPayload: effectPayload,
      requiredPermission: effect.requiredPermission || 'write',
      timeoutMs: effect.timeoutMs ? String(effect.timeoutMs) : '',
    };
  }
  return base;
};

export const serializeRuleEffect = (effect: DeviceRuleEffectFormState, payload?: unknown): ConnectedDeviceEventRuleEffect => {
  const base = {
    ...(effect.originalEffect?.type === effect.type ? effect.originalEffect : undefined),
    id: effect.id,
    enabled: effect.enabled,
    required: effect.required,
    delaySeconds: effect.delayEnabled && effect.delaySeconds.trim() ? Number(effect.delaySeconds) : undefined,
    label: effect.label.trim() || undefined,
  };
  const target = effect.targetKind === 'device'
    ? { kind: 'device' as const, deviceId: effect.targetDeviceId }
    : { kind: 'event_device' as const };
  const text = { title: effect.title.trim() || undefined, message: effect.message.trim() || undefined };
  switch (effect.type) {
    case 'notify':
      return { ...base, type: 'notify', ...text, delivery: effect.delivery };
    case 'post_message':
      return { ...base, type: 'post_message', ...text, delivery: effect.delivery === 'origin_conversation' ? 'origin_conversation' : 'dedicated_conversation', notify: effect.notify, includeEventMedia: effect.includeEventMedia };
    case 'run_ai':
      return { ...base, type: 'run_ai', ...text, delivery: effect.delivery === 'origin_conversation' ? 'origin_conversation' : 'dedicated_conversation', instructions: effect.instructions.trim(), notifyOnCompletion: effect.notify, includeEventMedia: effect.includeEventMedia };
    case 'invoke_device_action': {
      const storedPayload = effect.action === effect.originalAction ? effect.originalPayload : undefined;
      const result: Extract<ConnectedDeviceEventRuleEffect, { type: 'invoke_device_action' }> = { ...base, type: 'invoke_device_action', target, action: effect.action.trim(),
        payload: payload ?? storedPayload,
        requiredPermission: effect.requiredPermission,
        timeoutMs: effect.timeoutMs.trim() ? Number(effect.timeoutMs) : undefined,
      };
      if (result.payload === undefined) delete result.payload;
      if (result.timeoutMs === undefined) delete result.timeoutMs;
      return result;
    }
    case 'realtime_media':
      return { ...base, type: 'realtime_media', target, operation: effect.operation, sourceId: effect.sourceId, profileId: effect.profileId,
        maximumSeconds: Number(effect.maximumSeconds),
        prompt: effect.operation === 'analyze_stream' ? effect.prompt.trim() : undefined,
        frameCount: effect.operation === 'analyze_stream' ? Number(effect.frameCount) : undefined,
        retainEvidence: effect.operation === 'analyze_stream' ? effect.retainEvidence : undefined,
      };
    default:
      throw new Error('This rule contains an unsupported effect. It has not been changed.');
  }
};

export const getCameraRuleSources = (devices: ConnectedDevice[], triggerDeviceId: string, effect: DeviceRuleEffectFormState) =>
  getCandidateActionDevices(devices, triggerDeviceId, effect)
    .filter(device => device.status !== 'revoked')
    .flatMap(device => device.realtimeMediaSources ?? [])
    .filter(source => source.publisherModes.includes('whip'));

export const validateCameraRuleEffect = (devices: ConnectedDevice[], triggerDeviceId: string, effect: DeviceRuleEffectFormState): string | undefined => {
  if (!['start_stream', 'start_recording', 'analyze_stream'].includes(effect.operation)) return 'Choose a camera operation.';
  if (effect.targetKind === 'device' && !effect.targetDeviceId) return 'Choose a target camera device.';
  if (!getCameraRuleSources(devices, triggerDeviceId, effect).some(source => source.sourceId === effect.sourceId && source.profiles.some(profile => profile.id === effect.profileId))) {
    return 'Choose a source and profile currently advertised by the target device.';
  }
  const duration = Number(effect.maximumSeconds);
  if (!Number.isInteger(duration) || duration < 30 || duration > 1800) return 'Camera rule duration must be between 30 and 1,800 seconds.';
  if (effect.operation !== 'analyze_stream') return undefined;
  if (!effect.prompt.trim() || effect.prompt.length > 8000) return 'Camera analysis needs a prompt of 1 to 8,000 characters.';
  const frames = Number(effect.frameCount);
  if (!Number.isInteger(frames) || frames < 1 || frames > 5) return 'Camera analysis must use between 1 and 5 frames.';
  return undefined;
};

const payloadToParameterValues = (payload: unknown): Record<string, string> => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }

  return Object.entries(payload as Record<string, unknown>).reduce<Record<string, string>>((values, [key, value]) => {
    if (['string', 'number', 'boolean'].includes(typeof value)) {
      values[key] = String(value);
    }
    return values;
  }, {});
};

export const getKnownActionOptions = (devices: ConnectedDevice[], triggerDeviceId: string, effect: DeviceRuleEffectFormState) => {
  const targetDevices = effect.targetKind === 'device'
    ? devices.filter(device => device.id === effect.targetDeviceId)
    : triggerDeviceId
      ? devices.filter(device => device.id === triggerDeviceId)
      : devices;
  const options = new Map<string, string>();
  for (const device of targetDevices) {
    for (const descriptor of device.actionDescriptors ?? []) {
      options.set(descriptor.action, `${descriptor.label} (${descriptor.action})`);
    }
    for (const action of device.supportedActions ?? []) {
      if (!options.has(action)) options.set(action, action);
    }
  }
  return [...options.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
};

export const getCandidateActionDevices = (devices: ConnectedDevice[], triggerDeviceId: string, effect: DeviceRuleEffectFormState): ConnectedDevice[] =>
  effect.targetKind === 'device'
    ? devices.filter(device => device.id === effect.targetDeviceId)
    : triggerDeviceId
      ? devices.filter(device => device.id === triggerDeviceId)
      : devices;

export const findActionDescriptor = (
  devices: ConnectedDevice[],
  triggerDeviceId: string,
  effect: DeviceRuleEffectFormState,
): DeviceActionDescriptor | undefined => {
  for (const device of getCandidateActionDevices(devices, triggerDeviceId, effect)) {
    const descriptor = [
      ...(device.actionDescriptors ?? []),
      ...(device.latestConnection?.actionDescriptors ?? []),
    ].find(candidate => candidate.action === effect.action);
    if (descriptor) return descriptor;
  }
  return undefined;
};

export const getDefaultParameterValue = (parameter: DeviceActionParameterDescriptor): string => {
  if (parameter.defaultValue !== undefined) {
    return String(parameter.defaultValue);
  }
  if (!parameter.advanced && parameter.required && parameter.type === 'boolean') {
    return 'false';
  }
  return '';
};

export const getDefaultParameterValues = (parameters?: DeviceActionParameterDescriptor[]): Record<string, string> => {
  const values: Record<string, string> = {};
  for (const parameter of parameters ?? []) {
    const defaultValue = getDefaultParameterValue(parameter);
    if (!parameter.advanced && defaultValue !== '') {
      values[parameter.name] = defaultValue;
    }
  }
  return values;
};
