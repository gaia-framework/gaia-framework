import { trimTrailingSlash } from "../transport/urls.js";
export interface ConnectedDeviceEnrollmentClient {
  kind?: string;
  version?: string;
}

export interface CreateConnectedDeviceEnrollmentOptions {
  backendApiUrl: string;
  apiAccessKey: string;
  label?: string;
  deviceKind?: string;
  deviceName?: string;
  expiresInMinutes?: number;
  transport?: "local_agent_websocket" | "mqtt";
}

export interface CreateConnectedDeviceEnrollmentResult {
  enrollment: {
    id: string;
    status: string;
    requestedLabel?: string;
    requestedDeviceKind?: string;
    requestedDeviceName?: string;
    runtimeKind: string;
    expiresAt: string;
    createdAt: string;
    updatedAt: string;
  };
  userCode: string;
}

export interface RedeemConnectedDeviceEnrollmentOptions {
  backendApiUrl: string;
  code: string;
  deviceName?: string;
  deviceKind?: string;
  platform?: string;
  client?: ConnectedDeviceEnrollmentClient;
  mqttCertificateProof?: MqttCertificateProof;
}

export interface RedeemConnectedDeviceEnrollmentResult {
  deviceId: string;
  keyPrefix: string;
  deviceKey: string;
  device?: unknown;
  credential?: unknown;
  mqtt?: DeviceRuntimeMqttEnrollmentCredential;
}

interface DeviceRuntimeMqttCredentialBase {
  brokerUrl: string;
  clientId: string;
  topicRoot: string;
  protocolVersion: 5;
  caCertificate?: string;
}

type DeviceRuntimeMqttPasswordCredential = DeviceRuntimeMqttCredentialBase & {
  provider?: "mosquitto";
  username: string;
  password: string;
  authentication?: { type: "username_password" };
};

type DeviceRuntimeMqttX509Binding = DeviceRuntimeMqttCredentialBase & {
  provider: "azure_event_grid";
  authentication: {
    type: "x509_thumbprint";
    authenticationName: string;
    thumbprintSha256: string;
    expiresAt: string;
    provisionedAt: string;
  };
};

export type DeviceRuntimeMqttEnrollmentCredential =
  | DeviceRuntimeMqttPasswordCredential
  | DeviceRuntimeMqttX509Binding;

export type DeviceRuntimeMqttCredential =
  | DeviceRuntimeMqttPasswordCredential
  | (DeviceRuntimeMqttX509Binding & {
    authentication: DeviceRuntimeMqttX509Binding["authentication"] & {
      certificatePem: string;
      privateKeyPem: string;
    };
  });

export interface RotateConnectedDeviceCredentialOptions {
  backendApiUrl: string;
  deviceKey: string;
  mqttCertificateProof?: MqttCertificateProof;
}

export interface RotateConnectedDeviceCredentialResult {
  deviceId: string;
  keyPrefix: string;
  deviceKey: string;
  credential?: unknown;
  mqtt?: DeviceRuntimeMqttEnrollmentCredential;
}

export async function createConnectedDeviceEnrollment(
  options: CreateConnectedDeviceEnrollmentOptions,
): Promise<CreateConnectedDeviceEnrollmentResult> {
  const response = await fetch(`${trimApiUrl(options.backendApiUrl)}/connected-devices/enrollments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.apiAccessKey}`,
    },
    body: JSON.stringify({
      label: options.label,
      deviceKind: options.deviceKind,
      deviceName: options.deviceName,
      expiresInMinutes: options.expiresInMinutes,
      transport: options.transport,
    }),
  });

  if (!response.ok) {
    throw new Error(await buildEnrollmentError(response, "Failed to create connected device enrollment"));
  }

  return response.json() as Promise<CreateConnectedDeviceEnrollmentResult>;
}

export async function redeemConnectedDeviceEnrollment(
  options: RedeemConnectedDeviceEnrollmentOptions,
): Promise<RedeemConnectedDeviceEnrollmentResult> {
  const response = await fetch(`${trimApiUrl(options.backendApiUrl)}/connected-devices/enrollments/redeem`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      code: options.code,
      deviceName: options.deviceName,
      deviceKind: options.deviceKind,
      platform: options.platform,
      client: options.client,
      mqttCertificateProof: options.mqttCertificateProof,
    }),
  });

  if (!response.ok) {
    throw new Error(await buildEnrollmentError(response, "Failed to redeem connected device enrollment"));
  }

  return response.json() as Promise<RedeemConnectedDeviceEnrollmentResult>;
}

export async function rotateConnectedDeviceCredential(
  options: RotateConnectedDeviceCredentialOptions,
): Promise<RotateConnectedDeviceCredentialResult> {
  const response = await fetch(`${trimApiUrl(options.backendApiUrl)}/connected-devices/credentials/rotate`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.deviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ mqttCertificateProof: options.mqttCertificateProof }),
  });

  if (!response.ok) {
    throw new Error(await buildEnrollmentError(response, "Failed to rotate connected device credential"));
  }

  return response.json() as Promise<RotateConnectedDeviceCredentialResult>;
}

function trimApiUrl(backendApiUrl: string): string {
  return trimTrailingSlash(backendApiUrl);
}

async function buildEnrollmentError(response: Response, prefix: string): Promise<string> {
  const responseMessage = await readErrorResponse(response);
  const details = responseMessage ? ` (${responseMessage})` : "";
  return `${prefix}: ${response.status} ${response.statusText}${details}`;
}

async function readErrorResponse(response: Response): Promise<string | undefined> {
  const text = await response.text().catch(() => "");
  if (!text) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // Fall through to the plain text response.
  }

  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}
import type { MqttCertificateProof } from "../transport/mqttCertificateIdentity.js";
