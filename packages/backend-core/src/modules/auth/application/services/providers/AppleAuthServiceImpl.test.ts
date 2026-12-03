import { expect } from "chai";
import sinon from "sinon";
import { AppleAuthServiceImpl } from "./AppleAuthServiceImpl.js";
import { JwtService } from "../../../../../shared/interfaces/JwtService.js";
import { JwtServiceImpl } from "../../../infrastructure/services/JwtServiceImpl.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { LoggerService } from "../../../../../index.js";
import { ConfigService } from "@gaia-framework/config";

describe("AppleAuthServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let jwtService: sinon.SinonStubbedInstance<JwtService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let service: AppleAuthServiceImpl;
  let configService: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();

    configService = sandbox.createStubInstance<ConfigService>(ConfigService);
    configService.getString.withArgs("auth.providers.apple.clientId").returns("clientId");
    configService.getString.withArgs("auth.providers.apple.callbackUrl").returns("https://callback.url");
    configService.getString.withArgs("auth.providers.apple.teamId").returns("teamId");
    configService.getString.withArgs("auth.providers.apple.keyId").returns("keyId");
    configService.getString.withArgs("auth.providers.apple.privateKey").returns("PRIVATEKEY");
    configService.getString.withArgs("auth.providers.apple.bundleId").returns("bundleId");

    jwtService = sandbox.createStubInstance<JwtService>(JwtServiceImpl);
    loggerService = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);

    service = new AppleAuthServiceImpl(jwtService, loggerService, configService);
  });

  afterEach(() => {
    sandbox.restore();
    sinon.restore();
  });

  describe("generateAuthUrl", () => {
    it("should generate a valid Apple auth URL", () => {
      const url = service.generateAuthUrl("https://redirect.me");
      expect(url).to.include("https://appleid.apple.com/auth/authorize");
      expect(url).to.include("client_id=clientId");
      expect(url).to.include("redirect_uri=https%3A%2F%2Fcallback.url");
      expect(url).to.include("state=");
    });
  });

  describe("createAppleClientSecret", () => {
    it("should create a signed JWT", () => {
      jwtService.sign.returns("signedJWT");
      const result = service.createAppleClientSecret();
      expect(result).to.equal("signedJWT");
      expect(jwtService.sign.calledOnce).to.equal(true);
    });
  });

  describe("exchangeCodeForTokens", () => {
    it("should exchange code for tokens", async () => {
      sandbox.stub(service, "createAppleClientSecret").returns("clientSecret");
      const fakeResponse = {
        ok: true,
        json: sandbox.stub().resolves({ access_token: "token", id_token: "idtoken" })
      };
      sandbox.stub(global, "fetch").resolves(fakeResponse as any);

      const result = await service.exchangeCodeForTokens("code123");
      expect(result.access_token).to.equal("token");
      expect(result.id_token).to.equal("idtoken");
    });

    it("should throw on error response", async () => {
      sandbox.stub(service, "createAppleClientSecret").returns("clientSecret");
      const fakeResponse = {
        ok: false,
        json: sandbox.stub().resolves({ error: "invalid_grant" })
      };
      sandbox.stub(global, "fetch").resolves(fakeResponse as any);

      await expect(service.exchangeCodeForTokens("badcode")).to.be.rejectedWith("Apple authentication failed.");
      expect(loggerService.warn.calledWith(
        'Apple authorization code exchange rejected',
        { category: 'provider_rejection' },
      )).to.equal(true);
    });
  });

  describe("decodeIdToken", () => {
    it("should decode a valid id_token", () => {
      jwtService.decode.withArgs("idtoken").returns({ sub: "user123" });
      const result = service.decodeIdToken("idtoken");
      expect(result.sub).to.equal("user123");
    });

    it("should throw for invalid id_token", () => {
      jwtService.decode.withArgs("badtoken").returns(null);
      expect(() => service.decodeIdToken("badtoken")).to.throw("Invalid id_token");
    });
  });

  describe("verifyIdToken", () => {
    let jwtVerifyStub: sinon.SinonStub;

    beforeEach(() => {
      jwtVerifyStub = sandbox.stub(service, "jwtVerifyWrapper");
    });

    afterEach(() => {
      sandbox.restore();
    });

    it("should verify a valid idToken", async () => {
      const payload = {
        aud: "clientId",
        exp: Math.floor(Date.now() / 1000) + 1000,
        sub: "user123",
        email: "user@example.com"
      };
      jwtVerifyStub.resolves({ payload } as any);

      const result = await service.verifyIdToken("idToken");
      expect(result.sub).to.equal("user123");
      expect(result.aud).to.equal("clientId");
      expect(result.email).to.equal("user@example.com");
    });

    it("should throw if audience is invalid", async () => {
      const payload = {
        aud: "wrongAud",
        exp: Math.floor(Date.now() / 1000) + 1000
      };
      jwtVerifyStub.resolves({ payload } as any);

      await expect(service.verifyIdToken("idToken")).to.be.rejectedWith("Apple identity token is invalid or expired.");
    });

    it("should throw if token expired", async () => {
      const payload = {
        aud: "clientId",
        exp: Math.floor(Date.now() / 1000) - 1000
      };
      jwtVerifyStub.resolves({ payload } as any);

      await expect(service.verifyIdToken("idToken")).to.be.rejectedWith("Token expired");
    });

    it("should throw if jwtVerify fails", async () => {
      jwtVerifyStub.rejects(new Error("bad signature"));

      await expect(service.verifyIdToken("idToken")).to.be.rejectedWith("Apple identity token is invalid or expired.");
    });
  });
});
