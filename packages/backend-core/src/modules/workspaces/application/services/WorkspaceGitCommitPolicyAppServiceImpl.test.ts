import { expect } from "chai";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import type { WorkspaceRunAppService } from "../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import type { GitHubCommitIdentityProvider } from "../../../../shared/integrations/github/GitHubCommitIdentityProvider.js";
import type { WorkspaceRun } from "../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import { WorkspaceGitCommitPolicyAppServiceImpl } from "./WorkspaceGitCommitPolicyAppServiceImpl.js";
import { WorkspaceGitCommitPolicyError } from "./WorkspaceGitCommitPolicyAppService.js";

describe("WorkspaceGitCommitPolicyAppServiceImpl", () => {
  let runs: sinon.SinonStubbedInstance<WorkspaceRunAppService>;
  let identities: sinon.SinonStubbedInstance<GitHubCommitIdentityProvider>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let service: WorkspaceGitCommitPolicyAppServiceImpl;

  beforeEach(() => {
    runs = { verifyRunTokenAndGetRun: sinon.stub() } as never;
    identities = { resolve: sinon.stub() } as never;
    config = { getString: sinon.stub() } as never;
    runs.verifyRunTokenAndGetRun.resolves(activeRun());
    identities.resolve.resolves({
      app: { name: "mygaia[bot]", email: "99+mygaia[bot]@users.noreply.github.com" },
      human: { name: "example-user", email: "7+example-user@users.noreply.github.com" },
    });
    config.getString.withArgs("frontendBaseUrl").returns("https://app.example.test/");
    service = new WorkspaceGitCommitPolicyAppServiceImpl(runs, identities, config);
  });

  afterEach(() => sinon.restore());

  it("composes App identity, human co-author, and owning Run provenance", async () => {
    expect(await service.resolvePolicy(input())).to.deep.equal({
      author: { name: "mygaia[bot]", email: "99+mygaia[bot]@users.noreply.github.com" },
      committer: { name: "mygaia[bot]", email: "99+mygaia[bot]@users.noreply.github.com" },
      coAuthor: { name: "example-user", email: "7+example-user@users.noreply.github.com" },
      provenance: {
        runId: "native-run-1",
        runUrl: "https://app.example.test/conversations/conversation-1",
      },
    });
  });

  it("requires an owning AI Run", async () => {
    runs.verifyRunTokenAndGetRun.resolves(activeRun({ parentRunId: undefined }));
    await expect(service.resolvePolicy(input()))
      .to.be.rejectedWith(WorkspaceGitCommitPolicyError, "owning AI Run");
    sinon.assert.notCalled(identities.resolve);
  });

  it("rejects mismatched and invalid repositories before identity resolution", async () => {
    await expect(service.resolvePolicy(input({ runId: "other" }))).to.be.rejectedWith("does not match");
    await expect(service.resolvePolicy(input({ repoUrl: "https://example.com/repo" }))).to.be.rejectedWith("GitHub.com");
    sinon.assert.notCalled(identities.resolve);
  });
});

function input(overrides: Record<string, string> = {}) {
  return { runToken: "run-token", runId: "workspace-1", repoUrl: "https://github.com/gaia/repo.git", ...overrides };
}

function activeRun(overrides: Partial<WorkspaceRun> = {}): WorkspaceRun {
  return {
    id: "workspace-1", userId: "user-1", parentRunId: "native-run-1", conversationId: "conversation-1",
    status: "running", runnerImage: "executor", runnerProvider: "docker", createdAt: new Date(), ...overrides,
  };
}
