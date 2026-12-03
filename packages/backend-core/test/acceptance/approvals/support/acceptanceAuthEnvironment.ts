import { generateKeyPairSync, randomBytes } from "node:crypto";

export function createAcceptanceAuthEnvironment(issuer: string): Record<string, string> {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const kid = `gaia-acceptance-${randomBytes(8).toString("hex")}`;
    return {
        JWT_ISSUER: issuer,
        AUTH_ACCESS_TOKEN_ACTIVE_KID: kid,
        AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64: Buffer.from(privatePem, "utf8").toString("base64"),
        AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON: JSON.stringify({
            [kid]: Buffer.from(publicPem, "utf8").toString("base64"),
        }),
        AUTH_REFRESH_TOKEN_HMAC_KEY: randomBytes(48).toString("base64url"),
        AUTH_CSRF_HMAC_KEY: randomBytes(48).toString("base64url"),
    };
}
