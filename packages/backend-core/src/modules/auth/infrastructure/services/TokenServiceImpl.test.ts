import { expect } from "chai";
import crypto from "node:crypto";
import sinon from "sinon";
import jwt from "jsonwebtoken";
import { TokenServiceImpl } from "./TokenServiceImpl.js";
import { LoggerService } from "../../../../main.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";

describe("TokenServiceImpl", () => {
  const keys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const config = {
    jwtIssuer: "https://api.gaia.test",
    audience: "gaia-api",
    activeKid: "test-2026-08",
    privateKeyPem: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeys: { "test-2026-08": keys.publicKey.export({ type: "spki", format: "pem" }).toString() },
    accessTokenLifetimeSeconds: 900,
    clockToleranceSeconds: 0,
  };
  let service: TokenServiceImpl;
  let logger: sinon.SinonStubbedInstance<LoggerService>;

  beforeEach(() => {
    logger = sinon.createStubInstance(WinstonLoggerService);
    service = new TokenServiceImpl(config, logger);
  });

  afterEach(() => sinon.restore());

  it("issues and validates an ES256 access token with a key id", () => {
    const info = service.generateBearerToken({
      sub: "u1", sid: "s1", azp: "gaia-web", scope: "openid profile",
      auth_time: 1_700_000_000, amr: ["password"], acr: "baseline",
      gaiaSessionVersion: 2, token_use: "access",
    }, 60);
    const decoded = jwt.decode(info.token, { complete: true });
    expect(decoded?.header.alg).to.equal("ES256");
    expect(decoded?.header.kid).to.equal(config.activeKid);
    expect(decoded?.payload.sub).to.equal("u1");
    expect(service.validateBearerToken(info.token).isValid).to.equal(true);
  });

  it("rejects an unknown key id", () => {
    const foreign = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const token = jwt.sign({ sub: "u1", aud: "gaia-api", token_use: "access", jti: crypto.randomUUID() }, foreign.privateKey, {
      algorithm: "ES256", keyid: "unknown", issuer: config.jwtIssuer, expiresIn: 60,
    });
    expect(service.validateBearerToken(token).isValid).to.equal(false);
  });

  it("exposes public keys only through JWKS", () => {
    const jwks = service.getJwks();
    expect(jwks.keys).to.have.length(1);
    expect(jwks.keys[0]).to.include({ kid: config.activeKid, alg: "ES256", use: "sig" });
    expect(jwks.keys[0]).not.to.have.property("d");
  });
});
