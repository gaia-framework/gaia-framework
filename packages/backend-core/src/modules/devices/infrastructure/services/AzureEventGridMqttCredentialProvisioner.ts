import { X509Certificate, createHash, verify } from "node:crypto";
import type { TokenCredential } from "@azure/core-auth";
import type {
  MqttCredentialProvisioner,
  MqttCredentialProvisioningInput,
  ProvisionedMqttCredential,
} from "../../application/ports/services/MqttCredentialProvisioner.js";

const ARM_SCOPE = "https://management.azure.com/.default";
const API_VERSION = "2025-02-15";
const PROOF_MAX_AGE_MS = 5 * 60_000;
const RESOURCE_ID_PATTERN = /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.EventGrid\/namespaces\/[^/]+$/i;
const THUMBPRINT_PATTERN = /^[0-9a-f]{64}$/;
const TLS_CLIENT_AUTH_OID = "1.3.6.1.5.5.7.3.2";

export interface AzureEventGridMqttCredentialProvisionerOptions {
  namespaceResourceId: string;
  publicBrokerUrl: string;
  topicRoot: string;
  certificateValidityDays: number;
  credential: TokenCredential;
  fetcher?: typeof fetch;
  now?: () => Date;
}

interface EventGridClientResource {
  properties?: {
    authenticationName?: string;
    state?: "Enabled" | "Disabled";
    attributes?: Record<string, string>;
    clientCertificateAuthentication?: {
      validationScheme?: "ThumbprintMatch";
      allowedThumbprints?: string[];
    };
  };
}

export class AzureEventGridMqttCredentialProvisioner implements MqttCredentialProvisioner {
  private readonly namespaceResourceId: string;
  private readonly fetcher: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly options: AzureEventGridMqttCredentialProvisionerOptions) {
    this.namespaceResourceId = normalizeResourceId(options.namespaceResourceId);
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  async prepareGateway(_input: {
    clientIdPrefix: string;
    subscriptionGroup: string;
    username: string;
    password: string;
  }): Promise<void> {
    await this.getAccessToken();
  }

  async provision(input: MqttCredentialProvisioningInput): Promise<ProvisionedMqttCredential> {
    const proof = this.requireValidCertificateProof(input);
    const existingThumbprints = input.previousBrokerCredentialIds
      ?.map(parseBrokerCredentialId)
      .filter(item => item.deviceId === input.deviceId)
      .map(item => item.thumbprintSha256) ?? [];
    const allowedThumbprints = [...new Set([...existingThumbprints, proof.thumbprintSha256])];
    if (allowedThumbprints.length > 2) {
      throw new Error("Azure Event Grid certificate rotation supports at most two active thumbprints");
    }

    await this.putClient(input.deviceId, allowedThumbprints);
    return {
      brokerCredentialId: buildBrokerCredentialId(input.deviceId, proof.thumbprintSha256),
      brokerResourceId: `${this.namespaceResourceId}/clients/${input.deviceId}`,
      brokerUrl: this.options.publicBrokerUrl,
      clientId: `gaia-device-${input.deviceId}`,
      topicRoot: this.options.topicRoot,
      protocolVersion: 5,
      provider: "azure_event_grid",
      authentication: {
        type: "x509_thumbprint",
        authenticationName: input.deviceId,
        thumbprintSha256: proof.thumbprintSha256,
        expiresAt: proof.expiresAt.toISOString(),
        provisionedAt: this.now().toISOString(),
      },
    };
  }

  async revoke(brokerCredentialId: string): Promise<void> {
    const parsed = parseBrokerCredentialId(brokerCredentialId);
    const current = await this.getClient(parsed.deviceId);
    if (!current) return;
    const remaining = current.properties?.clientCertificateAuthentication?.allowedThumbprints
      ?.map(normalizeThumbprint)
      .filter(value => value !== parsed.thumbprintSha256) ?? [];
    if (remaining.length === 0) {
      await this.putClient(parsed.deviceId, [parsed.thumbprintSha256], "Disabled");
      await this.deleteClient(parsed.deviceId);
      return;
    }
    await this.putClient(parsed.deviceId, remaining);
  }

  private requireValidCertificateProof(input: MqttCredentialProvisioningInput): {
    thumbprintSha256: string;
    expiresAt: Date;
  } {
    if (!input.certificateProof
      || !input.certificateProofPurpose
      || !input.certificateProofBinding) {
      throw new Error("Azure Event Grid MQTT enrollment requires certificate proof of possession");
    }
    const proof = input.certificateProof;
    const certificate = parseCertificate(proof.certificatePem);
    const thumbprintSha256 = createHash("sha256").update(certificate.raw).digest("hex");
    if (normalizeThumbprint(proof.thumbprintSha256) !== thumbprintSha256) {
      throw new Error("MQTT certificate thumbprint does not match the certificate");
    }
    const signedAt = new Date(proof.signedAt);
    const now = this.now();
    if (!Number.isFinite(signedAt.getTime()) || Math.abs(now.getTime() - signedAt.getTime()) > PROOF_MAX_AGE_MS) {
      throw new Error("MQTT certificate proof is stale");
    }
    if (!/^[0-9a-f-]{36}$/i.test(proof.nonce)) {
      throw new Error("MQTT certificate proof nonce is invalid");
    }
    const validFrom = new Date(certificate.validFrom);
    const expiresAt = new Date(certificate.validTo);
    const maximumExpiry = new Date(now.getTime() + this.options.certificateValidityDays * 24 * 60 * 60_000 + 10 * 60_000);
    if (validFrom.getTime() > now.getTime() + 5 * 60_000
      || expiresAt <= now
      || expiresAt > maximumExpiry
      || !isSupportedDeviceCertificate(certificate)) {
      throw new Error("MQTT certificate validity is not acceptable");
    }
    const payload = buildProofPayload(
      input.certificateProofPurpose,
      input.certificateProofBinding,
      thumbprintSha256,
      proof.signedAt,
      proof.nonce,
    );
    const signature = Buffer.from(proof.signature, "base64url");
    if (!verify("sha256", Buffer.from(payload, "utf8"), certificate.publicKey, signature)) {
      throw new Error("MQTT certificate proof signature is invalid");
    }
    return { thumbprintSha256, expiresAt };
  }

  private async getClient(deviceId: string): Promise<EventGridClientResource | undefined> {
    const response = await this.request(this.clientUrl(deviceId), { method: "GET" }, [200, 404]);
    if (response.status === 404) return undefined;
    return response.json() as Promise<EventGridClientResource>;
  }

  private async putClient(
    deviceId: string,
    allowedThumbprints: readonly string[],
    state: "Enabled" | "Disabled" = "Enabled",
  ): Promise<void> {
    const response = await this.request(this.clientUrl(deviceId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        properties: {
          authenticationName: deviceId,
          state,
          attributes: { gaiaRole: "device" },
          clientCertificateAuthentication: {
            validationScheme: "ThumbprintMatch",
            allowedThumbprints,
          },
        },
      }),
    }, [200, 201]);
    await drain(response);
  }

  private async deleteClient(deviceId: string): Promise<void> {
    const response = await this.request(this.clientUrl(deviceId), { method: "DELETE" }, [200, 202, 204, 404]);
    await drain(response);
  }

  private clientUrl(deviceId: string): string {
    return `https://management.azure.com${this.namespaceResourceId}/clients/${encodeURIComponent(deviceId)}?api-version=${API_VERSION}`;
  }

  private async request(url: string, init: RequestInit, expectedStatuses: readonly number[]): Promise<Response> {
    const token = await this.getAccessToken();
    const response = await this.fetcher(url, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!expectedStatuses.includes(response.status)) {
      await drain(response);
      throw new Error(`Azure Event Grid control-plane request failed with status ${response.status}`);
    }
    return response;
  }

  private async getAccessToken(): Promise<string> {
    const result = await this.options.credential.getToken(ARM_SCOPE);
    if (!result?.token) throw new Error("Azure Event Grid control-plane authentication is unavailable");
    return result.token;
  }
}

function isSupportedDeviceCertificate(certificate: X509Certificate): boolean {
  return certificate.ca === false
    && certificate.publicKey.asymmetricKeyType === "ec"
    && certificate.publicKey.asymmetricKeyDetails?.namedCurve === "prime256v1"
    && certificate.keyUsage?.includes(TLS_CLIENT_AUTH_OID) === true
    && certificate.verify(certificate.publicKey);
}

function buildProofPayload(
  purpose: "enrollment" | "rotation",
  binding: string,
  thumbprintSha256: string,
  signedAt: string,
  nonce: string,
): string {
  return [
    "gaia-connected-device-certificate-proof-v1",
    purpose,
    binding.trim(),
    thumbprintSha256,
    signedAt,
    nonce,
  ].join("\n");
}

function parseCertificate(pem: string): X509Certificate {
  if (pem.length > 16_384 || !pem.includes("BEGIN CERTIFICATE")) {
    throw new Error("MQTT certificate is invalid");
  }
  try {
    return new X509Certificate(pem);
  } catch {
    throw new Error("MQTT certificate is invalid");
  }
}

function buildBrokerCredentialId(deviceId: string, thumbprintSha256: string): string {
  return `eventgrid:${deviceId}:${normalizeThumbprint(thumbprintSha256)}`;
}

function parseBrokerCredentialId(value: string): { deviceId: string; thumbprintSha256: string } {
  const [provider, deviceId, thumbprint, extra] = value.split(":");
  if (provider !== "eventgrid" || !/^[0-9a-f-]{36}$/i.test(deviceId ?? "") || extra) {
    throw new Error("Malformed Azure Event Grid broker credential identifier");
  }
  return { deviceId, thumbprintSha256: normalizeThumbprint(thumbprint ?? "") };
}

function normalizeThumbprint(value: string): string {
  const normalized = value.replaceAll(":", "").trim().toLowerCase();
  if (!THUMBPRINT_PATTERN.test(normalized)) throw new Error("MQTT certificate thumbprint is invalid");
  return normalized;
}

function normalizeResourceId(value: string): string {
  const normalized = value.trim().replace(/\/$/, "");
  if (!RESOURCE_ID_PATTERN.test(normalized)) throw new Error("Azure Event Grid namespace resource ID is invalid");
  return normalized;
}

async function drain(response: Response): Promise<void> {
  await response.arrayBuffer().catch(() => undefined);
}
