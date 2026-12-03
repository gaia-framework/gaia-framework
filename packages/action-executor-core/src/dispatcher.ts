import { ActionContext, ActionRequest, ActionResponse } from "./types.js";

export type ActionHandler = (
  payload: any,
  context: ActionContext
) => Promise<void>;

export type DeviceActionKind = "sensor" | "actuator";
export type DeviceActionParameterType = "string" | "number" | "integer" | "boolean" | "enum";
export type DeviceActionParameterValue = string | number | boolean;

export interface DeviceActionParameterOption {
  label: string;
  value: DeviceActionParameterValue;
}

export interface DeviceActionParameterDescriptor {
  name: string;
  label: string;
  type: DeviceActionParameterType;
  required?: boolean;
  description?: string;
  defaultValue?: DeviceActionParameterValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: DeviceActionParameterOption[];
  advanced?: boolean;
}

export interface DeviceActionDescriptor {
  action: string;
  capability: string;
  capabilityLabel: string;
  label: string;
  kind: DeviceActionKind;
  parameters?: DeviceActionParameterDescriptor[];
}

export interface ActionCapabilityRegistration {
  capability: string;
  capabilityLabel: string;
  actions: Array<{
    action: string;
    label: string;
    kind: DeviceActionKind;
    parameters?: DeviceActionParameterDescriptor[];
    handler: ActionHandler;
  }>;
}

export class ActionExecutorCore {
  private handlers: Record<string, ActionHandler> = {};
  private descriptors: Record<string, DeviceActionDescriptor> = {};

  registerAction(
    action: string,
    handler: ActionHandler,
    descriptor?: Omit<DeviceActionDescriptor, "action">
  ) {
    this.handlers[action] = handler;
    if (descriptor) {
      this.descriptors[action] = normalizeDeviceActionDescriptor({ action, ...descriptor });
    } else {
      delete this.descriptors[action];
    }
  }

  registerCapability(registration: ActionCapabilityRegistration) {
    for (const action of registration.actions) {
      this.registerAction(action.action, action.handler, {
        capability: registration.capability,
        capabilityLabel: registration.capabilityLabel,
        label: action.label,
        kind: action.kind,
        parameters: action.parameters,
      });
    }
  }

  listActions(): string[] {
    return Object.keys(this.handlers).sort();
  }

  listActionDescriptors(): DeviceActionDescriptor[] {
    return Object.values(this.descriptors).sort((a, b) => a.action.localeCompare(b.action));
  }

  async handleMessage(message: ActionRequest, context: { sendResp: (resp: ActionResponse) => void, env: any, artifacts?: NonNullable<ActionContext["artifacts"]> }) {
    const handler = this.handlers[message.action];
    if (!handler) {
      context.sendResp({ id: message.id, action: message.action, success: false, error: `Unknown action: ${message.action}` });
      return;
    }

    try {
      await handler(message.payload, { ...context, messageId: message.id, action: message.action });
    } catch (error: any) {
      context.sendResp({
        id: message.id,
        action: message.action,
        success: false,
        error: error?.message || String(error),
      });
    }
  }
}

function normalizeDeviceActionDescriptor(descriptor: DeviceActionDescriptor): DeviceActionDescriptor {
  const action = requireDescriptorText(descriptor.action, "action", 120);
  const capability = requireDescriptorText(descriptor.capability, "capability", 80);
  const capabilityLabel = requireDescriptorText(descriptor.capabilityLabel, "capabilityLabel", 120);
  const label = requireDescriptorText(descriptor.label, "label", 120);
  if (descriptor.kind !== "sensor" && descriptor.kind !== "actuator") {
    throw new Error("Device action descriptor kind must be sensor or actuator");
  }

  const parameters = normalizeParameterDescriptors(descriptor.parameters);
  return {
    action,
    capability,
    capabilityLabel,
    label,
    kind: descriptor.kind,
    ...(parameters ? { parameters } : {}),
  };
}

function normalizeParameterDescriptors(parameters?: DeviceActionParameterDescriptor[]): DeviceActionParameterDescriptor[] | undefined {
  if (!parameters?.length) return undefined;

  const seen = new Set<string>();
  const normalized: DeviceActionParameterDescriptor[] = [];
  for (const parameter of parameters) {
    if (!parameter || typeof parameter !== "object") {
      throw new Error("Device action parameters must be objects");
    }
    const name = requireDescriptorText(parameter.name, "parameter.name", 64);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`Device action parameter name is invalid: ${name}`);
    }
    if (seen.has(name)) {
      throw new Error(`Device action parameter name is duplicated: ${name}`);
    }
    seen.add(name);

    const label = requireDescriptorText(parameter.label, "parameter.label", 120);
    const type = parameter.type;
    if (!["string", "number", "integer", "boolean", "enum"].includes(type)) {
      throw new Error(`Device action parameter type is invalid: ${String(type)}`);
    }

    const options = normalizeParameterOptions(parameter);
    validateParameterDefault(parameter, options);
    normalized.push({
      name,
      label,
      type,
      ...(parameter.required === undefined ? {} : { required: Boolean(parameter.required) }),
      ...(parameter.description ? { description: parameter.description.trim().slice(0, 240) } : {}),
      ...(parameter.defaultValue === undefined ? {} : { defaultValue: parameter.defaultValue }),
      ...(Number.isFinite(parameter.min) ? { min: parameter.min } : {}),
      ...(Number.isFinite(parameter.max) ? { max: parameter.max } : {}),
      ...(Number.isFinite(parameter.step) ? { step: parameter.step } : {}),
      ...(parameter.unit ? { unit: parameter.unit.trim().slice(0, 24) } : {}),
      ...(options ? { options } : {}),
      ...(parameter.advanced === undefined ? {} : { advanced: Boolean(parameter.advanced) }),
    });
  }

  return normalized;
}

function normalizeParameterOptions(parameter: DeviceActionParameterDescriptor): DeviceActionParameterOption[] | undefined {
  if (parameter.type !== "enum") {
    return undefined;
  }
  if (!parameter.options?.length) {
    throw new Error(`Enum parameter requires options: ${parameter.name}`);
  }
  return parameter.options.map((option) => {
    const label = requireDescriptorText(option.label, "parameter.options.label", 120);
    if (!isParameterValue(option.value)) {
      throw new Error(`Enum parameter option value is invalid: ${parameter.name}`);
    }
    return { label, value: option.value };
  });
}

function validateParameterDefault(parameter: DeviceActionParameterDescriptor, options?: DeviceActionParameterOption[]): void {
  if (parameter.defaultValue === undefined) return;
  if (!isParameterValue(parameter.defaultValue)) {
    throw new Error(`Device action parameter default value is invalid: ${parameter.name}`);
  }
  if (parameter.type === "enum" && !options?.some(option => option.value === parameter.defaultValue)) {
    throw new Error(`Enum parameter default value must match an option: ${parameter.name}`);
  }
  if ((parameter.type === "number" || parameter.type === "integer") && typeof parameter.defaultValue !== "number") {
    throw new Error(`Numeric parameter default value must be a number: ${parameter.name}`);
  }
  if (parameter.type === "integer" && !Number.isInteger(parameter.defaultValue)) {
    throw new Error(`Integer parameter default value must be an integer: ${parameter.name}`);
  }
  if (parameter.type === "boolean" && typeof parameter.defaultValue !== "boolean") {
    throw new Error(`Boolean parameter default value must be a boolean: ${parameter.name}`);
  }
  if (parameter.type === "string" && typeof parameter.defaultValue !== "string") {
    throw new Error(`String parameter default value must be a string: ${parameter.name}`);
  }
}

function requireDescriptorText(value: unknown, field: string, maxLength: number): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new Error(`Device action descriptor ${field} is required`);
  }
  return normalized.slice(0, maxLength);
}

function isParameterValue(value: unknown): value is DeviceActionParameterValue {
  return typeof value === "string" || typeof value === "number" && Number.isFinite(value) || typeof value === "boolean";
}
