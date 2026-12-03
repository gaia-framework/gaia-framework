import { expect } from "chai";
import type { AccessToken, TokenCredential } from "@azure/core-auth";
import { createHash, randomUUID, sign } from "node:crypto";
import { AzureEventGridMqttCredentialProvisioner } from "./AzureEventGridMqttCredentialProvisioner.js";

const namespaceResourceId = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-test/providers/Microsoft.EventGrid/namespaces/gaia-test";
const certificatePem = `-----BEGIN CERTIFICATE-----
MIIBlTCCATugAwIBAgIQXNuI2rmA7aFfgIbPBmXoNzAKBggqhkjOPQQDAjAgMR4w
HAYDVQQDExVHQUlBIENvbm5lY3RlZCBEZXZpY2UwHhcNMjYwODI4MDcyMTQyWhcN
MjcwODI4MDcyNjQyWjAgMR4wHAYDVQQDExVHQUlBIENvbm5lY3RlZCBEZXZpY2Uw
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASVqxowkqWwQ0KIFCBYBFG0pV8ycFUW
klrxrRsAvp9HztMZtmzapStR+qwW/G4l397mMBISLaj6IuTek8zy2J+ko1cwVTAM
BgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIHgDAWBgNVHSUBAf8EDDAKBggrBgEF
BQcDAjAdBgNVHQ4EFgQUQTDZDVi75Bs2Hr3oC1p9/U37bX0wCgYIKoZIzj0EAwID
SAAwRQIgMQK2k9bk0aK0I0o7g0KmyDSxtIOaucXUfbDU5x+aWSYCIQCNtn04tEjB
bF22dTGZVogOlygNP+2uahtUq7maqJV7nQ==
-----END CERTIFICATE-----`;
const privateKeyPem = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgz/quBHDrfA93GXYH
Xfsd3V1y9qzXGqm8V0zdwmOaJVOhRANCAASVqxowkqWwQ0KIFCBYBFG0pV8ycFUW
klrxrRsAvp9HztMZtmzapStR+qwW/G4l397mMBISLaj6IuTek8zy2J+k
-----END PRIVATE KEY-----`;
const certificateWithoutClientAuthPem = `-----BEGIN CERTIFICATE-----
MIIBQDCB56ADAgECAhEAtOXx0AJGXajRUIbcjXnTazAKBggqhkjOPQQDAjAgMR4w
HAYDVQQDExVHQUlBIENvbm5lY3RlZCBEZXZpY2UwHhcNMjYwODI4MDYxNDM5WhcN
MjcwODI4MDYxOTM5WjAgMR4wHAYDVQQDExVHQUlBIENvbm5lY3RlZCBEZXZpY2Uw
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATmwpDlc88sojFyIwl+q4+AHsXg+T4f
4WtXZoPJQl9UXhajA42EILQrw3UhkjtQ+I8h6lHVYhcbAVOdeVxmOp1SowIwADAK
BggqhkjOPQQDAgNIADBFAiAZUhGR2+oEXh/MNu9IMvjZjFxNl/gnqmiup6G1WQD9
aQIhAI1v9bHyxsm00iEVNHgZVH4amCIcecM1nh0sCIKaXHGZ
-----END CERTIFICATE-----`;
const privateKeyWithoutClientAuthPem = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgyAu7nGNKxgc19cM5
BHbUv4mxW4E7nJnKU2o8VwRZ6nWhRANCAATmwpDlc88sojFyIwl+q4+AHsXg+T4f
4WtXZoPJQl9UXhajA42EILQrw3UhkjtQ+I8h6lHVYhcbAVOdeVxmOp1S
-----END PRIVATE KEY-----`;
const testNow = new Date("2026-08-28T07:27:00.000Z");
const thumbprintSha256 = createHash("sha256").update(Buffer.from(certificatePem.match(/-----BEGIN CERTIFICATE-----\n([\s\S]+)\n-----END CERTIFICATE-----/)![1].replace(/\s/g, ""), "base64")).digest("hex");

class StaticCredential implements TokenCredential {
  getToken(): Promise<AccessToken> {
    return Promise.resolve({ token: "arm-token", expiresOnTimestamp: Date.now() + 60_000 });
  }
}

describe("AzureEventGridMqttCredentialProvisioner", () => {
  it("verifies proof of possession and provisions a thumbprint-bound client", async () => {
    const proof = createProof("enrollment", "ABCD-2345");
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provisioner = new AzureEventGridMqttCredentialProvisioner({
      namespaceResourceId,
      publicBrokerUrl: "mqtts://gaia-test.eastus2-1.ts.eventgrid.azure.net:8883",
      topicRoot: "gaia/v1",
      certificateValidityDays: 365,
      credential: new StaticCredential(),
      fetcher: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response("{}", { status: 201 });
      },
      now: () => testNow,
    });

    const result = await provisioner.provision({
      deviceId: "13a3dd0d-9915-4aad-9b93-ed61d96c3a18",
      enrollmentId: "enrollment-1",
      certificateProof: proof,
      certificateProofPurpose: "enrollment",
      certificateProofBinding: "ABCD-2345",
    });

    expect(result.provider).to.equal("azure_event_grid");
    if (result.provider !== "azure_event_grid") throw new Error("Expected Event Grid credential");
    expect(result.authentication.type).to.equal("x509_thumbprint");
    expect(result.authentication.provisionedAt).to.equal(testNow.toISOString());
    const body = JSON.parse(String(requests[0]?.init.body)) as any;
    expect(body.properties.authenticationName).to.equal("13a3dd0d-9915-4aad-9b93-ed61d96c3a18");
    expect(body.properties.clientCertificateAuthentication.allowedThumbprints).to.deep.equal([thumbprintSha256]);
    expect(String(requests[0]?.init.headers)).not.to.contain(privateKeyPem);
  });

  it("rejects a proof bound to another purpose", async () => {
    const proof = createProof("enrollment", "ABCD-2345");
    const provisioner = new AzureEventGridMqttCredentialProvisioner({
      namespaceResourceId,
      publicBrokerUrl: "mqtts://gaia-test.eastus2-1.ts.eventgrid.azure.net:8883",
      topicRoot: "gaia/v1",
      certificateValidityDays: 365,
      credential: new StaticCredential(),
      fetcher: async () => new Response("{}", { status: 201 }),
      now: () => testNow,
    });

    await expectRejected(provisioner.provision({
      deviceId: "13a3dd0d-9915-4aad-9b93-ed61d96c3a18",
      enrollmentId: "rotation-1",
      certificateProof: proof,
      certificateProofPurpose: "rotation",
      certificateProofBinding: "13a3dd0d-9915-4aad-9b93-ed61d96c3a18",
    }), /signature is invalid/);
  });

  it("rejects a self-signed certificate that is not valid for TLS client authentication", async () => {
    const proof = createProof(
      "enrollment",
      "ABCD-2345",
      certificateWithoutClientAuthPem,
      privateKeyWithoutClientAuthPem,
    );
    const provisioner = new AzureEventGridMqttCredentialProvisioner({
      namespaceResourceId,
      publicBrokerUrl: "mqtts://gaia-test.eastus2-1.ts.eventgrid.azure.net:8883",
      topicRoot: "gaia/v1",
      certificateValidityDays: 365,
      credential: new StaticCredential(),
      fetcher: async () => new Response("{}", { status: 201 }),
      now: () => testNow,
    });

    await expectRejected(provisioner.provision({
      deviceId: "13a3dd0d-9915-4aad-9b93-ed61d96c3a18",
      enrollmentId: "enrollment-1",
      certificateProof: proof,
      certificateProofPurpose: "enrollment",
      certificateProofBinding: "ABCD-2345",
    }), /validity is not acceptable/);
  });

  it("disables and removes the provider client when the last thumbprint is revoked", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provisioner = new AzureEventGridMqttCredentialProvisioner({
      namespaceResourceId,
      publicBrokerUrl: "mqtts://gaia-test.eastus2-1.ts.eventgrid.azure.net:8883",
      topicRoot: "gaia/v1",
      certificateValidityDays: 365,
      credential: new StaticCredential(),
      fetcher: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({
            properties: {
              authenticationName: "13a3dd0d-9915-4aad-9b93-ed61d96c3a18",
              state: "Enabled",
              clientCertificateAuthentication: {
                validationScheme: "ThumbprintMatch",
                allowedThumbprints: [thumbprintSha256],
              },
            },
          });
        }
        return new Response(null, { status: init?.method === "DELETE" ? 204 : 200 });
      },
    });

    await provisioner.revoke(`eventgrid:13a3dd0d-9915-4aad-9b93-ed61d96c3a18:${thumbprintSha256}`);

    expect(requests.map(request => request.init.method ?? "GET")).to.deep.equal(["GET", "PUT", "DELETE"]);
    const disabled = JSON.parse(String(requests[1]!.init.body)) as { properties: { state: string } };
    expect(disabled.properties.state).to.equal("Disabled");
  });
});

function createProof(
  purpose: "enrollment" | "rotation",
  binding: string,
  certificate = certificatePem,
  privateKey = privateKeyPem,
) {
  const signedAt = testNow.toISOString();
  const nonce = randomUUID();
  const thumbprint = createHash("sha256").update(Buffer.from(certificate.match(/-----BEGIN CERTIFICATE-----\n([\s\S]+)\n-----END CERTIFICATE-----/)![1].replace(/\s/g, ""), "base64")).digest("hex");
  const payload = [
    "gaia-connected-device-certificate-proof-v1",
    purpose,
    binding,
    thumbprint,
    signedAt,
    nonce,
  ].join("\n");
  return {
    certificatePem: certificate,
    thumbprintSha256: thumbprint,
    signedAt,
    nonce,
    signature: sign("sha256", Buffer.from(payload), privateKey).toString("base64url"),
  };
}

async function expectRejected(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let failure: unknown;
  try {
    await promise;
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
  expect((failure as Error).message).to.match(pattern);
}
