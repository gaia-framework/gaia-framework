import { expect } from "chai";
import type { ConfigService } from "@gaia-framework/config";
import { GitHubAppProfileResolverImpl } from "./GitHubAppProfileResolverImpl.js";

describe("GitHubAppProfileResolverImpl", () => {
  it("preserves an opaque webhook secret exactly", async () => {
    const values = new Map<string, string>([
      ["integrations.github.appProfiles.codeReview.appId", "123"],
      ["integrations.github.appProfiles.codeReview.privateKey", "-----BEGIN PRIVATE KEY-----\\nkey\\n-----END PRIVATE KEY-----"],
      ["integrations.github.appProfiles.codeReview.webhookSecret", "  meaningful secret  "],
    ]);
    const config = {
      getOptionalString(key: string) { return values.get(key); },
    } as ConfigService;

    const profile = await new GitHubAppProfileResolverImpl(config).resolve("codeReview");

    expect(profile.webhookSecret).to.equal("  meaningful secret  ");
  });
});
