import { expect } from "chai";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import sinon from "sinon";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { AppleController } from "./AppleController.js";
import { AppleAuthServiceImpl } from "../../../../application/services/providers/AppleAuthServiceImpl.js";
import { AuthAppService } from "../../../../application/services/auth/AuthAppService.js";
import { AllowedUserAppService } from "../../../../application/services/access-control/AllowedUserAppService.js";
import { UserAppService } from "../../../../../user/application/services/UserAppService.js";
import { LoggerService } from "../../../../../../core/domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";

describe("AppleController", () => {
  let sandbox: sinon.SinonSandbox;
  let appleAuthService: sinon.SinonStubbedInstance<AppleAuthServiceImpl>;
  let authAppService: Pick<AuthAppService, "linkAppleIdentity" | "getIdentityLinkReturnTarget">;
  let isAllowed: sinon.SinonStub;
  let replaceBrowserSession: sinon.SinonStub;
  let controller: AppleController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    appleAuthService = sandbox.createStubInstance(AppleAuthServiceImpl);
    appleAuthService.exchangeCodeForTokens.resolves({ id_token: "id-token" } as any);
    appleAuthService.verifyIdToken.resolves({
      sub: "apple-user-1",
      email: "apple@example.com",
    } as any);

    authAppService = {
      linkAppleIdentity: sandbox.stub().rejects(new Error("apple identity is already linked to another user")),
      getIdentityLinkReturnTarget: sandbox.stub().resolves("https://gaia.example.com/#settings/linked-accounts"),
    };
    isAllowed = sandbox.stub().resolves(true);
    replaceBrowserSession = sandbox.stub();

    const configService = {
      getString: sandbox.stub().callsFake((key: string) => {
        if (key === "frontendBaseUrl") {
          return "https://gaia.example.com";
        }
        if (key === "gaiaAccessMode") {
          return "restricted";
        }
        return "";
      }),
      getStringArray: sandbox.stub().withArgs("frontendAllowedUrls").returns(["https://gaia.example.com"]),
    };

    controller = new AppleController(
      {} as UserAppService,
      appleAuthService,
      authAppService as AuthAppService,
      {
        info: sandbox.stub(),
        error: sandbox.stub(),
      } as unknown as LoggerService,
      { isAllowed } as unknown as AllowedUserAppService,
      configService as unknown as ConfigService,
      {
        access: sandbox.stub().callsFake(request => request.cookies?.gaia_access),
        replace: replaceBrowserSession,
        createCsrfToken: sandbox.stub().returns('csrf-token'),
      } as any,
    );

    const state = Buffer.from(JSON.stringify({
      clientRedirectURI: "https://gaia.example.com/#settings/linked-accounts",
      linkToken: "link-token",
    })).toString("base64");

    req = nodeMocksHttp.createRequest({
      method: "POST",
      body: {
        code: "apple-code",
        state,
      },
      ip: "127.0.0.1",
      headers: {
        "user-agent": "test-agent",
      },
    });
    res = nodeMocksHttp.createResponse();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("redirects duplicate Apple link errors with a stable error code", async () => {
    await controller.handleCallback(req, res);

    expect(res.statusCode).to.equal(302);
    const redirectUrl = new URL(res._getRedirectUrl());
    expect(redirectUrl.origin).to.equal("https://gaia.example.com");
    expect(redirectUrl.hash).to.equal("#settings/linked-accounts");
    expect(redirectUrl.searchParams.get("linkProvider")).to.equal("apple");
    expect(redirectUrl.searchParams.get("linkStatus")).to.equal("error");
    expect(redirectUrl.searchParams.get("errorCode")).to.equal("identity_link_conflict");
    expect(redirectUrl.searchParams.get("error")).to.equal("This Apple account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.");
  });

  it("uses the callback bound to the link token instead of provider state", async () => {
    (authAppService.linkAppleIdentity as sinon.SinonStub).resolves();
    const state = Buffer.from(JSON.stringify({
      clientRedirectURI: "https://attacker.example/callback",
      linkToken: "link-token",
    })).toString("base64");
    req = nodeMocksHttp.createRequest({
      method: "POST",
      body: { code: "apple-code", state },
    });

    await controller.handleCallback(req, res);

    const redirectUrl = new URL(res._getRedirectUrl());
    expect(redirectUrl.origin).to.equal("https://gaia.example.com");
    expect(redirectUrl.hash).to.equal("#settings/linked-accounts");
    expect(redirectUrl.searchParams.get("linkStatus")).to.equal("success");
    sinon.assert.notCalled(replaceBrowserSession);
  });

  it("returns a restricted-access denial to the trusted Account Access page", async () => {
    isAllowed.resolves(false);

    await controller.handleCallback(req, res);

    expect(res.statusCode).to.equal(302);
    const redirectUrl = new URL(res._getRedirectUrl());
    expect(redirectUrl.origin).to.equal("https://gaia.example.com");
    expect(redirectUrl.hash).to.equal("#settings/linked-accounts");
    expect(redirectUrl.searchParams.get("linkProvider")).to.equal("apple");
    expect(redirectUrl.searchParams.get("linkStatus")).to.equal("error");
    expect(redirectUrl.searchParams.get("errorCode")).to.equal("identity_link_email_not_allowed");
    expect(redirectUrl.searchParams.get("error")).to.equal(
      "This Apple account is not permitted by this GAIA deployment. Ask an administrator to add it to the allowed-user list.",
    );
    sinon.assert.notCalled(authAppService.linkAppleIdentity as sinon.SinonStub);
    sinon.assert.notCalled(replaceBrowserSession);
  });

  const state = 'a'.repeat(43);
  const hostedCallbacks = [
    ['Apple', `com.gaiaframework.gaia:/account-access/callback?client_state=${state}`],
    ['Apple HTTPS', `https://signed.example/account-access/native/ios/callback?client_state=${state}`],
    ['Windows', `http://127.0.0.1:51234/account-access/callback?client_state=${state}&native_mode=self_hosted`],
    ['Android', `https://connect.example.test/account-access/native/android/callback?client_state=${state}&native_mode=self_hosted`],
  ] as const;

  for (const [client, callback] of hostedCallbacks) {
    it(`resumes a hosted ${client} form POST on the same origin before exchanging the Apple code`, async () => {
      const target = authAppService.getIdentityLinkReturnTarget as sinon.SinonStub;
      target.rejects(new AppError(403, 'Sign in again', { code: 'account_access_session_mismatch' }));
      target.withArgs('link-token', 'apple', 'same-user-cookie').resolves(callback);
      (authAppService.linkAppleIdentity as sinon.SinonStub).resolves();
      req.body.state = Buffer.from(JSON.stringify({ clientRedirectURI: callback, linkToken: 'link-token' })).toString('base64');
      await controller.handleCallback(req, res);
      expect(res.statusCode).to.equal(200);
      expect(res.getHeader('cache-control')).to.equal('no-store');
      expect(res._getData()).to.include('Link Apple account</button>');
      expect(res._getData()).not.to.include('<script>');
      sinon.assert.notCalled(appleAuthService.exchangeCodeForTokens);
      req.body.continueLink = '1';
      res = nodeMocksHttp.createResponse();
      await controller.handleCallback(req, res);
      expect(res.statusCode).to.equal(403);
      expect(res._getData()).not.to.include('<form');
      sinon.assert.notCalled(appleAuthService.exchangeCodeForTokens);
      req.cookies = { gaia_access: 'same-user-cookie' };
      res = nodeMocksHttp.createResponse();
      await controller.handleCallback(req, res);
      if (client === 'Apple') {
        expect(new URL(res._getRedirectUrl()).searchParams.get('linkStatus')).to.equal('success');
      } else {
        const expected = new URL(callback);
        expected.searchParams.set('linkProvider', 'apple');
        expected.searchParams.set('linkStatus', 'success');
        expect(res.statusCode).to.equal(200);
        expect(res.getHeader('referrer-policy')).to.equal('no-referrer');
        expect(res._getData()).to.include(`href="${expected.href.replaceAll('&', '&amp;')}"`);
      }
      sinon.assert.calledOnce(appleAuthService.exchangeCodeForTokens);
    });
  }

  for (const [client, callback] of hostedCallbacks) {
    it(`returns the verified ${client} result without resubmitting the provider response`, async () => {
      const target = authAppService.getIdentityLinkReturnTarget as sinon.SinonStub;
      target.withArgs('link-token', 'apple', 'matched-account').resolves(callback);
      (authAppService.linkAppleIdentity as sinon.SinonStub).resolves();
      req.cookies = { gaia_access: 'matched-account' };
      req.body.continueLink = 'auto';
      await controller.handleCallback(req, res);
      expect(res.statusCode).to.equal(200);
      const html: string = res._getData();
      const href = html.match(/<a class="return" href="([^"]+)"/)?.[1];
      const expected = new URL(callback);
      expected.searchParams.set('linkProvider', 'apple');
      expected.searchParams.set('linkStatus', 'success');
      expect(href?.replaceAll('&amp;', '&')).to.equal(expected.href);
      expect(html).not.to.include(req.body.code);
      expect(html).not.to.include('<form');
      expect(res.getHeader('referrer-policy')).to.equal('no-referrer');
      sinon.assert.calledOnce(appleAuthService.exchangeCodeForTokens);
      sinon.assert.calledOnce(authAppService.linkAppleIdentity as sinon.SinonStub);
    });
  }

  it("keeps the redirect for a registered web result even when auto continuation is requested", async () => {
    req.body.continueLink = 'auto';
    await controller.handleCallback(req, res);
    expect(res.statusCode).to.equal(302);
    expect(new URL(res._getRedirectUrl()).origin).to.equal('https://gaia.example.com');
  });

  it("returns Apple cancellation to the trusted Account Access page", async () => {
    req.body = {
      error: 'user_cancelled_authorize',
      state: req.body.state,
    };

    await controller.handleCallback(req, res);

    expect(res.statusCode).to.equal(302);
    const redirectUrl = new URL(res._getRedirectUrl());
    expect(redirectUrl.origin).to.equal("https://gaia.example.com");
    expect(redirectUrl.hash).to.equal("#settings/linked-accounts");
    expect(redirectUrl.searchParams.get("linkProvider")).to.equal("apple");
    expect(redirectUrl.searchParams.get("linkStatus")).to.equal("error");
    expect(redirectUrl.searchParams.get("errorCode")).to.equal("identity_link_cancelled");
    expect(redirectUrl.searchParams.get("error")).to.equal("Apple linking was cancelled.");
    sinon.assert.notCalled(appleAuthService.exchangeCodeForTokens);
    sinon.assert.notCalled(authAppService.linkAppleIdentity as sinon.SinonStub);
  });

  it("offers a return action when Apple cancels before the browser account check", async () => {
    const callback = `com.gaiaframework.gaia:/account-access/callback?client_state=${'b'.repeat(43)}`;
    (authAppService.getIdentityLinkReturnTarget as sinon.SinonStub).rejects(
      new AppError(403, 'Sign in again', { code: 'account_access_session_mismatch' }),
    );
    req.body = {
      error: 'user_cancelled_authorize',
      state: Buffer.from(JSON.stringify({ clientRedirectURI: callback, linkToken: 'link-token' })).toString(
        'base64',
      ),
    };
    await controller.handleCallback(req, res);
    expect(res.statusCode).to.equal(200);
    expect(res._getData()).to.include('<button type="submit">Return to GAIA</button>');
    expect(res._getData()).not.to.include('<button type="submit">Link Apple account</button>');
    sinon.assert.notCalled(appleAuthService.exchangeCodeForTokens);
    sinon.assert.notCalled(authAppService.linkAppleIdentity as sinon.SinonStub);
  });

  it("returns an invalid Apple identity response to the trusted Account Access page", async () => {
    appleAuthService.verifyIdToken.resolves({ email: "apple@example.com" } as any);

    await controller.handleCallback(req, res);

    expect(res.statusCode).to.equal(302);
    const redirectUrl = new URL(res._getRedirectUrl());
    expect(redirectUrl.origin).to.equal("https://gaia.example.com");
    expect(redirectUrl.hash).to.equal("#settings/linked-accounts");
    expect(redirectUrl.searchParams.get("linkProvider")).to.equal("apple");
    expect(redirectUrl.searchParams.get("linkStatus")).to.equal("error");
    expect(redirectUrl.searchParams.get("error")).to.equal("Failed to link Apple account.");
    sinon.assert.notCalled(authAppService.linkAppleIdentity as sinon.SinonStub);
    sinon.assert.notCalled(replaceBrowserSession);
  });

  it("returns a client error for an invalid Apple sign-in identity response", async () => {
    appleAuthService.verifyIdToken.resolves({ email: "apple@example.com" } as any);
    req.body = { code: "apple-code" };

    await controller.handleCallback(req, res);

    expect(res.statusCode).to.equal(400);
    expect(res._getData()).to.equal("Invalid identity response from Apple.");
    sinon.assert.notCalled(authAppService.linkAppleIdentity as sinon.SinonStub);
    sinon.assert.notCalled(replaceBrowserSession);
  });

  it("keeps restricted-access denials generic outside an Account Access link", async () => {
    isAllowed.resolves(false);
    const state = Buffer.from(JSON.stringify({
      clientRedirectURI: "https://gaia.example.com",
    })).toString("base64");
    req = nodeMocksHttp.createRequest({
      method: "POST",
      body: { code: "apple-code", state },
    });

    await controller.handleCallback(req, res);

    expect(res.statusCode).to.equal(401);
    expect(res._getJSONData()).to.deep.equal({ error: "Unauthorized email" });
    sinon.assert.notCalled(authAppService.linkAppleIdentity as sinon.SinonStub);
    sinon.assert.notCalled(replaceBrowserSession);
  });

  it("allows a hosted native continuation on a trusted frontend origin", () => {
    const continuation = "https://gaia.example.com/login?redirect=https%3A%2F%2Fapi.gaia.example.com%2Foauth%2Fauthorize";
    req = nodeMocksHttp.createRequest({
      method: "GET",
      query: { redirect_uri: continuation, client_id: "gaia-web" },
    });
    res = nodeMocksHttp.createResponse();
    appleAuthService.generateAuthUrl.returns("https://appleid.apple.com/auth/authorize");

    controller.authorizeApple(req, res);

    expect(res.statusCode).to.equal(302);
    expect(res._getRedirectUrl()).to.equal("https://appleid.apple.com/auth/authorize");
  });

  it("rejects a hosted continuation on a lookalike origin", () => {
    req = nodeMocksHttp.createRequest({
      method: "GET",
      query: { redirect_uri: "https://gaia.example.com.evil.test/login", client_id: "gaia-web" },
    });
    res = nodeMocksHttp.createResponse();

    controller.authorizeApple(req, res);

    expect(res.statusCode).to.equal(400);
    sinon.assert.notCalled(appleAuthService.generateAuthUrl);
  });
});
