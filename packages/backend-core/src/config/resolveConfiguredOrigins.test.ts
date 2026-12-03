import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import {
  resolveConfiguredHttpOrigins,
  resolveConfiguredOrigins,
} from "./resolveConfiguredOrigins.js";

describe("resolveConfiguredOrigins", () => {
  it("combines, normalizes, and deduplicates every configured client origin", () => {
    const configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString.withArgs("allowedOrigins")
      .returns("https://chat.example.com/, http://localhost:3000");
    configService.getOptionalString.withArgs("apiBaseUrl")
      .returns("https://api.example.com/v1");
    configService.getOptionalString.withArgs("frontendBaseUrl")
      .returns("https://chat.example.com");
    configService.getOptionalStringArray.withArgs("frontendAllowedUrls")
      .returns(["gaia://oauth-callback", "http://localhost:3000/"]);

    expect(resolveConfiguredOrigins(configService)).to.deep.equal([
      "https://chat.example.com",
      "http://localhost:3000",
      "https://api.example.com",
      "gaia://oauth-callback",
    ]);
    expect(resolveConfiguredHttpOrigins(configService)).to.deep.equal([
      "https://chat.example.com",
      "http://localhost:3000",
      "https://api.example.com",
    ]);
  });
});
