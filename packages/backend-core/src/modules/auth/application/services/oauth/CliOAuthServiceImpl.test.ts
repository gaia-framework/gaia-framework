import { expect } from "chai";
import crypto from "node:crypto";
import sinon from "sinon";
import { CliOAuthServiceImpl } from "./CliOAuthServiceImpl.js";
import { ConfigService } from "@gaia-framework/config";
import { AuthTokenAppService } from "../tokens/AuthTokenAppService.js";
import { AuthTokenAppServiceImpl } from "../tokens/AuthTokenAppServiceImpl.js";
import { AuthAppService } from "../auth/AuthAppService.js";
import { AuthAppServiceImpl } from "../auth/AuthAppServiceImpl.js";
import { UserService } from "../../../../user/domain/services/UserService.js";
import { UserServiceImpl } from "../../../../user/domain/services/UserServiceImpl.js";
import type { AssuranceEvaluationService } from "../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js";
import type { SecurityEventService } from "../../../../../core/domain/ports/services/security/SecurityEventService.js";
import type { OAuthAuthorizationCodeRepository } from "../../../domain/ports/repositories/OAuthAuthorizationCodeRepository.js";
import type { AuthorizationSessionRepository } from '../../../domain/ports/repositories/AuthorizationSessionRepository.js';
import type { MicrosoftIdentityGateway } from '../../ports/MicrosoftIdentityGateway.js';

describe("CliOAuthServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let service: CliOAuthServiceImpl;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let users: sinon.SinonStubbedInstance<UserService>;
  let codeRepository: sinon.SinonStubbedInstance<OAuthAuthorizationCodeRepository>;
  let authAppService: sinon.SinonStubbedInstance<AuthAppService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalStringArray.withArgs("auth.clients.enabledNativeApps").returns(["windows", "ios", "android"]);
    config.getString.withArgs("auth.identityLinkTokenHmacKey").returns("secret");
    config.getString.withArgs("frontendBaseUrl").returns("http://localhost:3000");
    config.getString.withArgs("apiBaseUrl").returns("http://localhost:3001");
    config.getString.withArgs("apiBasePath").returns("/api/v1");
    const authTokens = sandbox.createStubInstance<AuthTokenAppService>(AuthTokenAppServiceImpl);
    authAppService = sandbox.createStubInstance<AuthAppService>(AuthAppServiceImpl);
    users = sandbox.createStubInstance<UserService>(UserServiceImpl);
    users.findByUserId.resolves({ id: "user-1", status: "active", role: "user", type: "user" } as never);
    const assurance = { evaluate: sandbox.stub() } as unknown as AssuranceEvaluationService;
    const securityEvents = { record: sandbox.stub().resolves({}), countRecent: sandbox.stub().resolves(0) } as unknown as SecurityEventService;
    codeRepository = { create: sandbox.stub(), findByHash: sandbox.stub(), consume: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<OAuthAuthorizationCodeRepository>;
    const sessions = {
      findById: sandbox.stub().resolves({ id: 'session-1', userId: 'user-1', authenticationProvider: 'email' }),
    } as unknown as AuthorizationSessionRepository;
    const microsoftIdentityGateway = {
      policy: {
        enabled: true,
        appClientId: 'client',
        appRegistrationTenantId: '11111111-1111-1111-1111-111111111111',
        organizationTenantPolicy: { mode: 'single', allowedTenantIds: [] },
        enablePersonalAccounts: false,
        requiredDelegatedScopes: ['api.access'],
        authority: 'https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111',
      },
      verifyHumanCredential: sandbox.stub(),
      isSessionAllowed: sandbox.stub().returns(true),
    } as MicrosoftIdentityGateway;
    service = new CliOAuthServiceImpl(config, authTokens, authAppService, users, assurance, securityEvents, codeRepository, sessions, microsoftIdentityGateway);
  });

  afterEach(() => sandbox.restore());

  it("stores a hashed one-time authorization code for a loopback client", async () => {
    const result = await service.authorize({ clientId: "gaia-cli", responseType: "code", redirectUri: "http://127.0.0.1:49152/callback",
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "cli", state: "state", userId: "user-1", sourceSessionId: "session-1", ip: "127.0.0.1", userAgent: "test" });
    expect(result.redirectTo).to.include("state=state");
    sinon.assert.calledOnce(codeRepository.create);
    expect(codeRepository.create.firstCall.args[0]).to.include({ clientId: "gaia-cli", codeChallengeMethod: "S256", sourceSessionId: "session-1" });
    expect(codeRepository.create.firstCall.args[0]).to.include({ authenticationProvider: 'email' });
  });

  it("preserves a native client's requested login method through the hosted login redirect", async () => {
    const result = await service.authorize({ clientId: "gaia-winui", responseType: "code", redirectUri: "http://127.0.0.1:49152/callback",
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "openid profile offline_access", state: "state-value-long-enough", loginMethod: "msentra", ip: "127.0.0.1", userAgent: "test" });

    const loginUrl = new URL(result.loginRedirect!);
    expect(loginUrl.pathname).to.equal("/login");
    expect(loginUrl.searchParams.get("login_method")).to.equal("msentra");
    expect(loginUrl.searchParams.get("native_oauth")).to.equal("1");
    const authorizeUrl = new URL(loginUrl.searchParams.get("redirect")!);
    expect(authorizeUrl.searchParams.has("login_method")).to.equal(false);
  });

  for (const [path, expected] of [['/', '/oauth/authorize'], ['/api/v1', '/api/v1/oauth/authorize']]) {
    it('retains the API mount in the browser continuation for ' + path, async () => {
      config.getString.withArgs('apiBasePath').returns(path);
      const result = await service.authorize({ clientId: 'gaia-winui', responseType: 'code',
        redirectUri: 'http://127.0.0.1:49152/callback', codeChallenge: 'challenge', codeChallengeMethod: 'S256',
        scope: 'openid profile offline_access', ip: '127.0.0.1', userAgent: 'test' });
      const continuation = new URL(new URL(result.loginRedirect!).searchParams.get('redirect')!);
      expect(continuation.pathname).to.equal(expected);
    });
  }

  it("resumes signed-out Apple authorization at the configured API mount", async () => {
    config.getOptionalStringArray.withArgs("auth.clients.enabledNativeApps").returns(["ios"]);
    for (const [mount, expectedPath] of [["/", "/oauth/authorize"], ["/api/v1/", "/api/v1/oauth/authorize"]]) {
      config.getString.withArgs("apiBasePath").returns(mount);
      const result = await service.authorize({
        clientId: "gaia-ios", responseType: "code", redirectUri: "com.gaiaframework.gaia:/oauth/callback",
        codeChallenge: "A".repeat(43), codeChallengeMethod: "S256", scope: "openid profile offline_access",
        state: "state-value-long-enough", ip: "127.0.0.1", userAgent: "test",
      });
      const login = new URL(result.loginRedirect!);
      const resume = new URL(login.searchParams.get("redirect")!);
      expect(resume.pathname).to.equal(expectedPath);
      expect(resume.searchParams.get("state")).to.equal("state-value-long-enough");
    }
  });

  it("requires the selected native login method even when a browser session already exists", async () => {
    const result = await service.authorize({ clientId: "gaia-winui", responseType: "code", redirectUri: "http://127.0.0.1:49152/callback",
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "openid profile offline_access", state: "state-value-long-enough",
      loginMethod: "apple", userId: "user-1", sourceSessionId: "browser-session", ip: "127.0.0.1", userAgent: "test" });

    expect(result.redirectTo).to.be.undefined;
    expect(new URL(result.loginRedirect!).searchParams.get("login_method")).to.equal("apple");
    sinon.assert.notCalled(codeRepository.create);
  });

  it("requires a fresh native login without carrying the prompt into the completion request", async () => {
    const result = await service.authorize({ clientId: "gaia-winui", responseType: "code", redirectUri: "http://127.0.0.1:49152/callback",
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "openid profile offline_access", state: "state-value-long-enough",
      prompt: "login", userId: "user-1", sourceSessionId: "browser-session", ip: "127.0.0.1", userAgent: "test" });

    expect(result.redirectTo).to.be.undefined;
    const loginUrl = new URL(result.loginRedirect!);
    expect(loginUrl.searchParams.get("prompt")).to.equal("login");
    expect(loginUrl.searchParams.get("native_oauth")).to.equal("1");
    const authorizeUrl = new URL(loginUrl.searchParams.get("redirect")!);
    expect(authorizeUrl.searchParams.has("prompt")).to.equal(false);
    sinon.assert.notCalled(codeRepository.create);
  });

  it("atomically consumes a matching PKCE code and creates a bound session", async () => {
    const verifier = "A".repeat(64);
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    codeRepository.findByHash.resolves({ id: "code-1", userId: "user-1", sourceSessionId: "session-1", codeHash: "hash", clientId: "gaia-cli",
      redirectUri: "http://127.0.0.1:49152/callback", codeChallenge: challenge, codeChallengeMethod: "S256", scopes: ["cli"],
      assuranceLevel: "baseline", authenticationMethods: ["password"], authenticationProvider: 'email',
      authenticatedAt: new Date(), expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() });
    codeRepository.consume.resolves(true);
    authAppService.generateTokens.resolves({ access_token: "access", refresh_token: "refresh" } as never);
    await service.exchangeCode({ grantType: "authorization_code", clientId: "gaia-cli", redirectUri: "http://127.0.0.1:49152/callback",
      code: "opaque", codeVerifier: verifier, ip: "127.0.0.1", userAgent: "test" });
    sinon.assert.calledWith(codeRepository.consume, "code-1", sinon.match.date);
    sinon.assert.calledWith(authAppService.generateTokens, "user-1", sinon.match({
      clientId: "gaia-cli", scopes: ["cli"], authenticationProvider: 'email',
    }));
  });

  it("rejects a non-loopback redirect", async () => {
    const result = await service.authorize({ clientId: "gaia-cli", responseType: "code", redirectUri: "https://evil.example/callback",
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "cli", userId: "user-1", ip: "127.0.0.1", userAgent: "test" });
    expect(result.error).to.equal("invalid_redirect_uri");
    sinon.assert.notCalled(codeRepository.create);
  });

  it("accepts only an exactly configured iOS universal-link redirect", async () => {
    config.getOptionalStringArray.withArgs("auth.clients.mobile.ios.redirectUris").returns([
      "https://app.example.test/oauth/native/ios/callback",
    ]);

    const accepted = await service.authorize({ clientId: "gaia-ios", responseType: "code",
      redirectUri: "https://app.example.test/oauth/native/ios/callback",
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "openid profile offline_access",
      userId: "user-1", sourceSessionId: "session-1", ip: "127.0.0.1", userAgent: "test" });
    expect(accepted.redirectTo).to.include("/oauth/native/ios/callback");

    const rejected = await service.authorize({ clientId: "gaia-ios", responseType: "code",
      redirectUri: "https://lookalike.example/oauth/native/ios/callback",
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "openid profile offline_access",
      userId: "user-1", ip: "127.0.0.1", userAgent: "test" });
    expect(rejected.error).to.equal("invalid_redirect_uri");
  });

  for (const [clientId, flag, redirectUri] of [
    ['gaia-winui', 'windows', 'http://127.0.0.1:49152/callback'],
    ['gaia-android', 'android', 'https://app.example.test/oauth/native/android/callback'],
  ]) {
    it(`binds ${clientId} opt-in callbacks to the configured issuer`, async () => {
      config.getOptionalStringArray.withArgs('auth.clients.mobile.android.redirectUris').returns([redirectUri]);
      const request = { clientId, redirectUri, nativeMode: 'self_hosted' as const, responseType: 'code',
        codeChallenge: 'A'.repeat(43), codeChallengeMethod: 'S256', state: 'state-value-long-enough',
        scope: 'openid profile offline_access', userId: 'user-1', sourceSessionId: 'session-1',
        ip: '127.0.0.1', userAgent: 'test' };
      config.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns([]);
      expect((await service.authorize(request)).error).to.equal('invalid_client');
      expect((await service.authorize({ ...request, nativeMode: undefined })).error).to.equal('invalid_client');
      config.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns([flag]);
      config.getString.withArgs('apiBaseUrl').returns('https://identity.example.test');
      expect((await service.authorize({ ...request, codeChallenge: 'short' })).error).to.equal('invalid_pkce');

      const response = new URL((await service.authorize(request)).redirectTo!);
      expect(response.searchParams.get('iss')).to.equal('https://identity.example.test');
      expect(response.searchParams.get('state')).to.equal(request.state);
      expect(response.searchParams.get('code')).to.be.a('string');
      const legacy = new URL((await service.authorize({ ...request, nativeMode: undefined })).redirectTo!);
      expect(legacy.searchParams.has('iss')).to.be.false;
    });
  }

  for (const redirectUri of ["com.gaiaframework.gaia:/oauth/callback", "https://chat.example.test/oauth/native/ios/callback"]) {
    it("binds OAuth state and issuer to " + redirectUri, async () => {
      const nativeMode = redirectUri.startsWith("https:") ? "self_hosted" as const : undefined;
      config.getOptionalStringArray.withArgs("auth.clients.mobile.ios.redirectUris").returns(["https://chat.example.test/oauth/native/ios/callback"]);
      const input = { clientId: "gaia-ios", responseType: "code", nativeMode, redirectUri, codeChallenge: "A".repeat(43),
        codeChallengeMethod: "S256", scope: "openid profile offline_access", state: "state-value-long-enough",
        userId: "user-1", sourceSessionId: "session-1", ip: "127.0.0.1", userAgent: "test" };
      config.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns([]);
      expect((await service.authorize(input)).error).to.equal("invalid_client");
      config.getOptionalStringArray.withArgs('auth.clients.enabledNativeApps').returns(['ios']);
      expect((await service.authorize({ ...input, codeChallenge: "short" })).error).to.equal("invalid_pkce");
      expect((await service.authorize({ ...input, state: "" })).error).to.equal("invalid_request");
      const result = await service.authorize(input);
      const callback = new URL(result.redirectTo!);
      expect(callback.searchParams.get("iss")).to.equal("http://localhost:3001");
      expect(callback.searchParams.get("state")).to.equal(input.state);
      users.findByUserId.resolves(null);
      const denied = new URL((await service.authorize(input)).redirectTo!);
      expect(denied.searchParams.get("error")).to.equal("access_denied");
      expect(denied.searchParams.get("iss")).to.equal(callback.searchParams.get("iss"));
      expect(denied.searchParams.get("state")).to.equal(input.state);
      expect(denied.searchParams.has("code")).to.be.false;
      for (const other of [redirectUri + "/", "com.gaiaframework.gaia://oauth/callback", redirectUri + "?extra=1"]) {
        expect((await service.authorize({ ...input, redirectUri: other })).error).to.equal("invalid_redirect_uri");
      }
    });
  }

  it("accepts only an exactly configured Android app-link redirect", async () => {
    const redirectUri = "https://app.example.test/oauth/native/android/callback";
    config.getOptionalStringArray.withArgs("auth.clients.mobile.android.redirectUris").returns([redirectUri]);

    const accepted = await service.authorize({ clientId: "gaia-android", responseType: "code",
      redirectUri,
      codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "openid profile offline_access",
      state: "state-value-long-enough", userId: "user-1", sourceSessionId: "session-1",
      ip: "127.0.0.1", userAgent: "test" });
    expect(accepted.redirectTo).to.include("/oauth/native/android/callback");

    for (const rejectedUri of [
      "https://lookalike.example/oauth/native/android/callback",
      `${redirectUri}?substitution=1`,
      "gaia://oauth/native/android/callback",
      "http://127.0.0.1:49152/callback",
    ]) {
      const rejected = await service.authorize({ clientId: "gaia-android", responseType: "code",
        redirectUri: rejectedUri,
        codeChallenge: "challenge", codeChallengeMethod: "S256", scope: "openid profile offline_access",
        state: "state-value-long-enough", userId: "user-1", sourceSessionId: "session-1",
        ip: "127.0.0.1", userAgent: "test" });
      expect(rejected.error).to.equal("invalid_redirect_uri");
    }
  });

  it("preserves Google as the requested Android hosted login method", async () => {
    const redirectUri = "https://app.example.test/oauth/native/android/callback";
    config.getOptionalStringArray.withArgs("auth.clients.mobile.android.redirectUris").returns([redirectUri]);

    const result = await service.authorize({ clientId: "gaia-android", responseType: "code",
      redirectUri, codeChallenge: "challenge", codeChallengeMethod: "S256",
      scope: "openid profile offline_access", state: "state-value-long-enough", loginMethod: "google",
      ip: "127.0.0.1", userAgent: "test" });

    const loginUrl = new URL(result.loginRedirect!);
    expect(loginUrl.pathname).to.equal("/login");
    expect(loginUrl.searchParams.get("login_method")).to.equal("google");
    expect(loginUrl.searchParams.get("native_oauth")).to.equal("1");
    const authorizeUrl = new URL(loginUrl.searchParams.get("redirect")!);
    expect(authorizeUrl.searchParams.get("client_id")).to.equal("gaia-android");
    expect(authorizeUrl.searchParams.get("redirect_uri")).to.equal(redirectUri);
    expect(authorizeUrl.searchParams.get("state")).to.equal("state-value-long-enough");
  });
});
