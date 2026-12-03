import { expect } from "chai";
import {
  InvalidGitHubRepositoryUrlError,
  normalizeGitHubRepositoryUrl,
} from "./GitHubRepositoryUrl.js";

describe("normalizeGitHubRepositoryUrl", () => {
  it("normalizes supported GitHub.com HTTPS repository URLs", () => {
    expect(normalizeGitHubRepositoryUrl("https://github.com/gaia-framework/gaia-framework"))
      .to.equal("https://github.com/gaia-framework/gaia-framework.git");
    expect(normalizeGitHubRepositoryUrl("https://github.com/gaia-framework/gaia-framework.git/"))
      .to.equal("https://github.com/gaia-framework/gaia-framework.git");
  });

  for (const repoUrl of [
    "http://github.com/owner/repository",
    "git@github.com:owner/repository.git",
    "https://github.com.evil.example/owner/repository",
    "https://api.github.com/owner/repository",
    "https://user:secret@github.com/owner/repository",
    "https://github.com:8443/owner/repository",
    "https://github.com/owner/repository?token=value",
    "https://github.com/owner/repository#fragment",
    "https://github.com/owner/repository/extra",
    "https://github.com/owner%2Frepository",
    "https://github.com/owner//repository",
    " https://github.com/owner/repository",
    "https://github.com/owner/repository\n",
    "https:\\github.com\\owner\\repository",
    "https://github.com/-owner/repository",
    "https://github.com/owner-/repository",
    "https://github.com/owner--name/repository",
    "https://github.com/owner/..",
  ]) {
    it(`rejects ${repoUrl}`, () => {
      expect(() => normalizeGitHubRepositoryUrl(repoUrl))
        .to.throw(InvalidGitHubRepositoryUrlError);
    });
  }
});
