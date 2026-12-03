import "reflect-metadata";
import { createHash, randomBytes, randomUUID, sign } from "node:crypto";
import {
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectKeyIdentifierExtension,
  X509CertificateGenerator,
  cryptoProvider,
} from "@peculiar/x509";

const CERTIFICATE_VALIDITY_MIN_DAYS = 1;
const CERTIFICATE_VALIDITY_MAX_DAYS = 365;

export interface MqttCertificateIdentity {
  certificatePem: string;
  privateKeyPem: string;
  thumbprintSha256: string;
  expiresAt: string;
}

export interface MqttCertificateProof {
  certificatePem: string;
  thumbprintSha256: string;
  signedAt: string;
  nonce: string;
  signature: string;
}

export async function createMqttCertificateIdentity(
  validityDays = 90,
): Promise<MqttCertificateIdentity> {
  if (!Number.isInteger(validityDays)
    || validityDays < CERTIFICATE_VALIDITY_MIN_DAYS
    || validityDays > CERTIFICATE_VALIDITY_MAX_DAYS) {
    throw new Error("MQTT certificate validity must be between 1 and 365 days");
  }

  cryptoProvider.set(globalThis.crypto);
  const keys = await globalThis.crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const notBefore = new Date(Date.now() - 5 * 60_000);
  const notAfter = new Date(Date.now() + validityDays * 24 * 60 * 60_000);
  const certificate = await X509CertificateGenerator.createSelfSigned({
    serialNumber: randomBytes(16).toString("hex"),
    name: "CN=GAIA Connected Device",
    notBefore,
    notAfter,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    keys,
    extensions: [
      new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new ExtendedKeyUsageExtension([ExtendedKeyUsage.clientAuth], true),
      await SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  const certificatePem = certificate.toString("pem");
  const privateKey = await globalThis.crypto.subtle.exportKey("pkcs8", keys.privateKey);
  const privateKeyPem = toPem("PRIVATE KEY", Buffer.from(privateKey));

  return {
    certificatePem,
    privateKeyPem,
    thumbprintSha256: createHash("sha256").update(Buffer.from(certificate.rawData)).digest("hex"),
    expiresAt: notAfter.toISOString(),
  };
}

export function createMqttCertificateProof(
  purpose: "enrollment" | "rotation",
  binding: string,
  identity: MqttCertificateIdentity,
  now = new Date(),
): MqttCertificateProof {
  const signedAt = now.toISOString();
  const nonce = randomUUID();
  const payload = buildMqttCertificateProofPayload(
    purpose,
    binding,
    identity.thumbprintSha256,
    signedAt,
    nonce,
  );
  return {
    certificatePem: identity.certificatePem,
    thumbprintSha256: identity.thumbprintSha256,
    signedAt,
    nonce,
    signature: sign("sha256", Buffer.from(payload, "utf8"), identity.privateKeyPem).toString("base64url"),
  };
}

export function buildMqttCertificateProofPayload(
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
    thumbprintSha256.toLowerCase(),
    signedAt,
    nonce,
  ].join("\n");
}

function toPem(label: string, bytes: Buffer): string {
  const body = bytes.toString("base64").match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}
