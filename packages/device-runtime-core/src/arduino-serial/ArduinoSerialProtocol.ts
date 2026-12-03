import type {
  DeviceActionDescriptor,
  DeviceActionParameterDescriptor,
} from "@gaia-framework/action-executor-core";
import type { DeviceEventDescriptor } from "@gaia-framework/local-agent";

export const ARDUINO_SERIAL_MAX_LINE_BYTES = 16 * 1024;

export interface ArduinoHello {
  type: "hello";
  device: string;
  name?: string;
  firmwareVersion?: string;
  actions: DeviceActionDescriptor[];
  events?: DeviceEventDescriptor[];
}

export interface ArduinoCommand {
  id: string;
  action: string;
  payload?: unknown;
}

export interface ArduinoCommandResult {
  id: string;
  success: boolean;
  payload?: unknown;
  error?: string;
}

export interface ArduinoEvent {
  event: string;
  payload?: unknown;
  severity?: "info" | "warn" | "error";
  occurredAt?: string;
}

export type ArduinoIncomingMessage = ArduinoHello | ArduinoCommandResult | ArduinoEvent;

const ACTION_PATTERN = /^[a-zA-Z0-9_.:-]{1,120}$/;

export function parseArduinoLine(line: string): ArduinoIncomingMessage {
  if (Buffer.byteLength(line, "utf8") > ARDUINO_SERIAL_MAX_LINE_BYTES) {
    throw new Error("Arduino serial line exceeded the maximum size");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error("Arduino serial line was not valid JSON");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Arduino serial message must be a JSON object");
  }

  const value = parsed as Record<string, unknown>;
  if (value.type === "hello") {
    return normalizeHello(value);
  }

  if (typeof value.id === "string" && "success" in value) {
    return normalizeResult(value);
  }

  if (typeof value.event === "string") {
    return normalizeEvent(value);
  }

  throw new Error("Arduino serial message did not match a supported shape");
}

export function serializeArduinoMessage(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

function normalizeHello(value: Record<string, unknown>): ArduinoHello {
  const device = readRequiredText(value.device, "device", 80);
  const actionsValue = value.actions;
  if (!Array.isArray(actionsValue) || actionsValue.length === 0) {
    throw new Error("Arduino hello must include at least one action descriptor");
  }

  const actions = actionsValue.map(normalizeActionDescriptor);
  const events = Array.isArray(value.events)
    ? value.events.map(normalizeEventDescriptor)
    : undefined;

  return {
    type: "hello",
    device,
    ...(typeof value.name === "string" && value.name.trim() ? { name: value.name.trim().slice(0, 120) } : {}),
    ...(typeof value.firmwareVersion === "string" && value.firmwareVersion.trim()
      ? { firmwareVersion: value.firmwareVersion.trim().slice(0, 80) }
      : {}),
    actions,
    ...(events?.length ? { events } : {}),
  };
}

function normalizeResult(value: Record<string, unknown>): ArduinoCommandResult {
  const id = readRequiredText(value.id, "id", 120);
  if (typeof value.success !== "boolean") {
    throw new Error("Arduino command result success must be boolean");
  }

  return {
    id,
    success: value.success,
    ...(value.payload !== undefined ? { payload: value.payload } : {}),
    ...(typeof value.error === "string" && value.error.trim()
      ? { error: sanitizeSerialError(value.error) }
      : {}),
  };
}

function normalizeEvent(value: Record<string, unknown>): ArduinoEvent {
  const event = readRequiredText(value.event, "event", 120);
  return {
    event,
    ...(value.payload !== undefined ? { payload: value.payload } : {}),
    ...(value.severity === "warn" || value.severity === "error" || value.severity === "info"
      ? { severity: value.severity }
      : {}),
    ...(typeof value.occurredAt === "string" && value.occurredAt.trim()
      ? { occurredAt: value.occurredAt }
      : {}),
  };
}

function normalizeActionDescriptor(value: unknown): DeviceActionDescriptor {
  if (!value || typeof value !== "object") {
    throw new Error("Arduino action descriptor must be an object");
  }

  const descriptor = value as Record<string, unknown>;
  const action = readRequiredText(descriptor.action, "action", 120);
  if (!ACTION_PATTERN.test(action)) {
    throw new Error(`Arduino action descriptor has an invalid action name: ${action}`);
  }

  const kind = descriptor.kind;
  if (kind !== "sensor" && kind !== "actuator") {
    throw new Error("Arduino action descriptor kind must be sensor or actuator");
  }

  const capability = typeof descriptor.capability === "string" && descriptor.capability.trim()
    ? descriptor.capability.trim()
    : inferCapability(action);
  const capabilityLabel = typeof descriptor.capabilityLabel === "string" && descriptor.capabilityLabel.trim()
    ? descriptor.capabilityLabel.trim()
    : labelize(capability);

  const parameters = Array.isArray(descriptor.parameters)
    ? descriptor.parameters.map(normalizeParameterDescriptor)
    : undefined;

  return {
    action,
    capability: capability.slice(0, 80),
    capabilityLabel: capabilityLabel.slice(0, 120),
    label: readRequiredText(descriptor.label, "label", 120),
    kind,
    ...(parameters?.length ? { parameters } : {}),
  };
}

function normalizeParameterDescriptor(value: unknown): DeviceActionParameterDescriptor {
  if (!value || typeof value !== "object") {
    throw new Error("Arduino action parameter descriptor must be an object");
  }

  const parameter = value as Record<string, unknown>;
  const type = parameter.type;
  if (type !== "string" && type !== "number" && type !== "integer" && type !== "boolean" && type !== "enum") {
    throw new Error("Arduino action parameter descriptor has an invalid type");
  }

  const options = Array.isArray(parameter.options)
    ? parameter.options
      .map(option => {
        if (!option || typeof option !== "object") return undefined;
        const entry = option as Record<string, unknown>;
        if (typeof entry.label !== "string") return undefined;
        if (typeof entry.value !== "string" && typeof entry.value !== "number" && typeof entry.value !== "boolean") return undefined;
        return { label: entry.label.slice(0, 120), value: entry.value };
      })
      .filter((option): option is { label: string; value: string | number | boolean } => Boolean(option))
    : undefined;

  return {
    name: readRequiredText(parameter.name, "parameter.name", 80),
    label: readRequiredText(parameter.label, "parameter.label", 120),
    type,
    ...(typeof parameter.required === "boolean" ? { required: parameter.required } : {}),
    ...(typeof parameter.description === "string" && parameter.description.trim()
      ? { description: parameter.description.trim().slice(0, 500) }
      : {}),
    ...(typeof parameter.defaultValue === "string" || typeof parameter.defaultValue === "number" || typeof parameter.defaultValue === "boolean"
      ? { defaultValue: parameter.defaultValue }
      : {}),
    ...(typeof parameter.min === "number" && Number.isFinite(parameter.min) ? { min: parameter.min } : {}),
    ...(typeof parameter.max === "number" && Number.isFinite(parameter.max) ? { max: parameter.max } : {}),
    ...(typeof parameter.step === "number" && Number.isFinite(parameter.step) ? { step: parameter.step } : {}),
    ...(typeof parameter.unit === "string" && parameter.unit.trim() ? { unit: parameter.unit.trim().slice(0, 24) } : {}),
    ...(options?.length ? { options } : {}),
    ...(typeof parameter.advanced === "boolean" ? { advanced: parameter.advanced } : {}),
  };
}

function normalizeEventDescriptor(value: unknown): DeviceEventDescriptor {
  if (!value || typeof value !== "object") {
    throw new Error("Arduino event descriptor must be an object");
  }

  const descriptor = value as Record<string, unknown>;
  const event = readRequiredText(descriptor.event, "event", 120);
  const capability = typeof descriptor.capability === "string" && descriptor.capability.trim()
    ? descriptor.capability.trim()
    : inferCapability(event);
  const capabilityLabel = typeof descriptor.capabilityLabel === "string" && descriptor.capabilityLabel.trim()
    ? descriptor.capabilityLabel.trim()
    : labelize(capability);
  const delivery = normalizeEventDelivery(descriptor.delivery);

  return {
    event,
    capability: capability.slice(0, 80),
    capabilityLabel: capabilityLabel.slice(0, 120),
    label: readRequiredText(descriptor.label, "label", 120),
    ...(delivery ? { delivery } : {}),
  };
}

function normalizeEventDelivery(value: unknown): DeviceEventDescriptor["delivery"] {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Arduino event delivery must be an object");
  }
  const delivery = value as Record<string, unknown>;
  if (Object.keys(delivery).some(key => key !== "mode" && key !== "maximumAgeMs")) {
    throw new Error("Arduino event delivery contains an unknown field");
  }
  const mode = delivery.mode;
  if (mode !== "best_effort" && mode !== "latest_state" && mode !== "durable_event") {
    throw new Error("Arduino event delivery mode is invalid");
  }
  const maximumAgeMs = delivery.maximumAgeMs;
  if (mode === "best_effort") {
    if (maximumAgeMs !== undefined) throw new Error("Best-effort Arduino events cannot define maximumAgeMs");
    return { mode };
  }
  if (!Number.isInteger(maximumAgeMs) || (maximumAgeMs as number) < 1_000 || (maximumAgeMs as number) > 24 * 60 * 60 * 1_000) {
    throw new Error("Reliable Arduino events require a bounded maximumAgeMs");
  }
  return { mode, maximumAgeMs: maximumAgeMs as number };
}

function readRequiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Arduino descriptor field ${field} is required`);
  }

  return value.trim().slice(0, maxLength);
}

function inferCapability(name: string): string {
  const [prefix] = name.split(/[_.:-]/);
  return prefix?.trim() || "arduino";
}

function labelize(value: string): string {
  return value
    .split(/[_.:-]/)
    .filter(Boolean)
    .map(part => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ") || "Arduino";
}

export function sanitizeSerialError(message: string): string {
  return message
    .replace(/gdk_[A-Za-z0-9_-]+_[A-Za-z0-9_-]+/g, "gdk_[redacted]")
    .slice(0, 500);
}
