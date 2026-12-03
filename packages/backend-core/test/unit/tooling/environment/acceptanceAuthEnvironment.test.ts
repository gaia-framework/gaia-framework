import { createPrivateKey, createPublicKey } from "node:crypto";
import assert from "node:assert/strict";
import { it as test } from "mocha";
import { createAcceptanceAuthEnvironment } from "../../../acceptance/approvals/support/acceptanceAuthEnvironment.ts";

test("creates a self-contained ES256 authorization environment", () => {
    const environment = createAcceptanceAuthEnvironment("http://127.0.0.1:3101");
    const privateKey = createPrivateKey({
        key: Buffer.from(environment.AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64, "base64"),
        format: "pem",
    });
    const publicKeys = JSON.parse(environment.AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON);
    const publicKey = createPublicKey({
        key: Buffer.from(publicKeys[environment.AUTH_ACCESS_TOKEN_ACTIVE_KID], "base64"),
        format: "pem",
    });
    assert.equal(environment.JWT_ISSUER, "http://127.0.0.1:3101");
    assert.equal(privateKey.asymmetricKeyType, "ec");
    assert.equal(publicKey.asymmetricKeyType, "ec");
    assert.equal(environment.AUTH_REFRESH_TOKEN_HMAC_KEY.length, 64);
    assert.equal(environment.AUTH_CSRF_HMAC_KEY.length, 64);
});
