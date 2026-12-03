import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { DiscordAuthServiceImpl } from "./DiscordAuthServiceImpl.js";

describe("DiscordAuthServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let service: DiscordAuthServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    configService = sandbox.createStubInstance<ConfigService>(ConfigService);
    configService.getString.withArgs("auth.providers.discord.clientId").returns("client-id");
    configService.getString.withArgs("auth.providers.discord.clientSecret").returns("client-secret");
    configService.getStringArray.withArgs("auth.providers.discord.scopes").returns(["identify"]);
    configService.getString.withArgs("apiBaseUrl").returns("https://api.gaiaframework.com");
    configService.getString.withArgs("apiBasePath").returns("/v1");
    service = new DiscordAuthServiceImpl(configService);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("uses the configured callback URL when present", () => {
    configService.getOptionalString.withArgs("auth.providers.discord.callbackUrl").returns("https://example.com/discord/callback");

    const authorizationUrl = new URL(service.generateLinkAuthorizationUrl("link-token"));

    expect(authorizationUrl.searchParams.get("redirect_uri")).to.equal("https://example.com/discord/callback");
  });

  it("derives the callback URL from the public API base URL when unset", () => {
    configService.getOptionalString.withArgs("auth.providers.discord.callbackUrl").returns("");

    const authorizationUrl = new URL(service.generateLinkAuthorizationUrl("link-token"));

    expect(authorizationUrl.searchParams.get("redirect_uri")).to.equal("https://api.gaiaframework.com/v1/auth/discord/callback");
  });

  it("normalizes repeated slashes when deriving the callback URL", () => {
    configService.getOptionalString.withArgs("auth.providers.discord.callbackUrl").returns(undefined);
    configService.getString.withArgs("apiBaseUrl").returns("https://api.gaiaframework.com///");
    configService.getString.withArgs("apiBasePath").returns("///v1///");

    const authorizationUrl = new URL(service.generateLinkAuthorizationUrl("link-token"));

    expect(authorizationUrl.searchParams.get("redirect_uri")).to.equal("https://api.gaiaframework.com/v1/auth/discord/callback");
  });

  it("rejects link authorization when Discord credentials are missing", () => {
    configService.getString.withArgs("auth.providers.discord.clientId").returns("");
    configService.getString.withArgs("auth.providers.discord.clientSecret").returns("");

    expect(() => service.generateLinkAuthorizationUrl("link-token"))
      .to.throw("Discord identity linking is not configured.");
  });
});
