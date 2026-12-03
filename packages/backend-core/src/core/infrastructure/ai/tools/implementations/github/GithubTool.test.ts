import { expect } from "chai";
import sinon from "sinon";
import { GithubTool } from "./GithubTool.js";
import { GithubService } from "./GithubService.js";
import { githubToolSchemas } from "./schemas.js";

describe("GithubTool", () => {
  it("can derive schemas for every GitHub function without missing handlers", () => {
    const tool = new GithubTool({} as GithubService);

    expect(tool.getSchemas().map((schema) => schema.name)).to.deep.equal(
      Object.values(githubToolSchemas).map((schema) => schema.name),
    );
  });

  it("routes schema names to their handlers", async () => {
    const githubService = {
      getRepositoryList: sinon.stub().resolves([{ name: "gaia-framework" }]),
      getIssues: sinon.stub().resolves([{ number: 1 }]),
    } as unknown as GithubService;
    const tool = new GithubTool(githubService);

    await expect(tool.handle("get_user_repo_list", {}, "user-1")).to.eventually.deep.equal([{ name: "gaia-framework" }]);
    await expect(tool.handle("get_repo_issues", { repo: "gaia-framework" }, "user-1")).to.eventually.deep.equal([{ number: 1 }]);

    sinon.assert.calledOnceWithExactly(githubService.getRepositoryList as any, "user-1");
    sinon.assert.calledOnceWithExactly(githubService.getIssues as any, { repo: "gaia-framework" }, "user-1");
  });
});
