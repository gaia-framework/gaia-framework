export interface MqttCertificateProof {
  certificatePem: string;
  thumbprintSha256: string;
  signedAt: string;
  nonce: string;
  signature: string;
}

interface ProvisionedMqttCredentialBase {
  brokerCredentialId: string;
  brokerResourceId?: string;
  brokerUrl: string;
  clientId: string;
  topicRoot: string;
  protocolVersion: 5;
  caCertificate?: string;
}

export type ProvisionedMqttCredential = ProvisionedMqttCredentialBase & (
  | {
    provider?: "mosquitto";
    username: string;
    password: string;
    authentication?: { type: "username_password" };
  }
  | {
    provider: "azure_event_grid";
    authentication: {
      type: "x509_thumbprint";
      authenticationName: string;
      thumbprintSha256: string;
      expiresAt: string;
      provisionedAt: string;
    };
  }
);

export interface MqttCredentialProvisioningInput {
  deviceId: string;
  enrollmentId: string;
  certificateProof?: MqttCertificateProof;
  certificateProofPurpose?: "enrollment" | "rotation";
  certificateProofBinding?: string;
  previousBrokerCredentialIds?: readonly string[];
}

export interface MqttCredentialProvisioner {
  prepareGateway(input: {
    clientIdPrefix: string;
    subscriptionGroup: string;
    username: string;
    password: string;
  }): Promise<void>;
  provision(input: MqttCredentialProvisioningInput): Promise<ProvisionedMqttCredential>;
  revoke(brokerCredentialId: string): Promise<void>;
}

export interface MqttCredentialProvisionerFactoryRuntime {
  readonly configuration: Readonly<{
    internalBrokerUrl: string;
    publicBrokerUrl: string;
    topicRoot: string;
  }>;
}

export type MqttCredentialProvisionerFactory = (
  runtime: MqttCredentialProvisionerFactoryRuntime,
) => MqttCredentialProvisioner | Promise<MqttCredentialProvisioner>;

export class MqttCredentialProvisionerRegistry {
  private provisioner?: MqttCredentialProvisioner;
  private registrationKey?: string;
  private registrationSource?: MqttCredentialProvisionerFactory | "mosquitto_dynamic_security" | "azure_event_grid_arm";

  isRegistered(
    registrationKey: string,
    registrationSource: MqttCredentialProvisionerFactory | "mosquitto_dynamic_security" | "azure_event_grid_arm",
  ): boolean {
    if (!this.provisioner) return false;
    if (
      this.registrationKey === registrationKey
      && this.registrationSource === registrationSource
    ) return true;
    throw new Error("An MQTT credential provisioner is already registered");
  }

  register(
    provisioner: MqttCredentialProvisioner,
    registrationKey = "unscoped",
    registrationSource: MqttCredentialProvisionerFactory | "mosquitto_dynamic_security" | "azure_event_grid_arm" = "mosquitto_dynamic_security",
  ): void {
    if (this.provisioner) throw new Error("An MQTT credential provisioner is already registered");
    this.provisioner = provisioner;
    this.registrationKey = registrationKey;
    this.registrationSource = registrationSource;
  }

  getRequired(): MqttCredentialProvisioner {
    if (!this.provisioner) {
      throw new Error("MQTT credential provisioning is unavailable");
    }
    return this.provisioner;
  }
}
