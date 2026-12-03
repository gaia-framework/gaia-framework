import "reflect-metadata";
import assert from "node:assert/strict";
import { X509Certificate, verify } from "node:crypto";
import test from "node:test";
import {
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  X509Certificate as PeculiarX509Certificate,
} from "@peculiar/x509";
import {
  buildMqttCertificateProofPayload,
  createMqttCertificateIdentity,
  createMqttCertificateProof,
} from "./mqttCertificateIdentity.js";

test("creates a P-256 certificate and purpose-bound proof without exposing the key in the proof", async () => {
  const identity = await createMqttCertificateIdentity(1);
  const proof = createMqttCertificateProof("enrollment", "ABCD-2345", identity);
  const certificate = new X509Certificate(identity.certificatePem);
  const payload = buildMqttCertificateProofPayload(
    "enrollment",
    "ABCD-2345",
    proof.thumbprintSha256,
    proof.signedAt,
    proof.nonce,
  );

  assert.equal(certificate.publicKey.asymmetricKeyType, "ec");
  assert.equal(certificate.publicKey.asymmetricKeyDetails?.namedCurve, "prime256v1");
  const parsedCertificate = new PeculiarX509Certificate(identity.certificatePem);
  assert.equal(
    parsedCertificate.getExtension(KeyUsagesExtension)?.usages,
    KeyUsageFlags.digitalSignature,
  );
  assert.deepEqual(
    Array.from(parsedCertificate.getExtension(ExtendedKeyUsageExtension)?.usages ?? []),
    [ExtendedKeyUsage.clientAuth],
  );
  assert.equal(proof.certificatePem, identity.certificatePem);
  assert.equal("privateKeyPem" in proof, false);
  assert.equal(verify("sha256", Buffer.from(payload), certificate.publicKey, Buffer.from(proof.signature, "base64url")), true);
});

test("rejects certificate lifetimes outside the supported bound", async () => {
  await assert.rejects(createMqttCertificateIdentity(0), /between 1 and 365 days/);
  await assert.rejects(createMqttCertificateIdentity(366), /between 1 and 365 days/);
});
