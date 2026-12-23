import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import type { GitHubInteractiveCredential, GitHubInteractiveCredentialProvider } from "../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { GitHubInteractiveCredentialError } from "../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import type { WorkspaceRunAppService } from "../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import type { WorkspaceRun } from "../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import { WorkspaceGitCredentialAppServiceImpl } from "./WorkspaceGitCredentialAppServiceImpl.js";
import { WorkspaceGitCredentialError } from "./WorkspaceGitCredentialAppService.js";

use(chaiAsPromised);

describe("WorkspaceGitCredentialAppServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let workspaceRuns: sinon.SinonStubbedInstance<WorkspaceRunAppService>;
  let githubCredentials: sinon.SinonStubbedInstance<GitHubInteractiveCredentialProvider>;
  let service: WorkspaceGitCredentialAppServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    workspaceRuns = { verifyRunTokenAndGetRun: sandbox.stub() } as never;
    githubCredentials = { resolve: sandbox.stub() } as never;
    workspaceRuns.verifyRunTokenAndGetRun.resolves(activeRun());
    service = new WorkspaceGitCredentialAppServiceImpl(workspaceRuns, githubCredentials);
  });

  afterEach(() => sandbox.restore());

  it('never grants generic credentials to local Docker, including old runs with no Computer', async () => {
    for (const inputRun of [
      { durable: false }, { durable: true }, { durable: true, computerId: 'pc', gui: true },
    ]) {
      workspaceRuns.verifyRunTokenAndGetRun.resolves({ ...activeRun(), runnerProvider: 'docker', ...inputRun });
      await expect(service.issueCredential(input())).to.be.rejectedWith(WorkspaceGitCredentialError);
    }
    sinon.assert.notCalled(githubCredentials.resolve);
  });

  it("returns a human-scoped credential for clone", async () => {
    const expiresAt = new Date("2026-08-16T18:00:00.000Z");
    githubCredentials.resolve.resolves({ token: "github-user-token", expiresAt, strategy: "github_app_user" });

    expect(await service.issueCredential(input())).to.deep.equal({ token: "github-user-token", expiresAt });
    sinon.assert.calledOnceWithExactly(githubCredentials.resolve, {
      userId: "user-1",
      repository: { owner: "owner", name: "repository" },
      operation: "read",
    });
  });

  it("requires write authority for push", async () => {
    githubCredentials.resolve.resolves({ token: "oauth-token", strategy: "oauth" });
    await service.issueCredential(input({ purpose: "push" }));
    expect(githubCredentials.resolve.firstCall.args[0].operation).to.equal("write");
  });

  it("rejects a mismatched asserted Run ID before credential resolution", async () => {
    await expect(service.issueCredential(input({ runId: "other-run" })))
      .to.be.rejectedWith(WorkspaceGitCredentialError, "Run ID does not match");
    sinon.assert.notCalled(githubCredentials.resolve);
  });

  it("rejects invalid repositories before credential resolution", async () => {
    await expect(service.issueCredential(input({ repoUrl: "https://example.com/owner/repository" })))
      .to.be.rejectedWith(WorkspaceGitCredentialError, "GitHub.com repository");
    sinon.assert.notCalled(githubCredentials.resolve);
  });

  it("preserves actionable user-authorization denial without leaking credentials", async () => {
    githubCredentials.resolve.rejects(new GitHubInteractiveCredentialError(
      "authorization_required",
      "GitHub user authorization is required",
    ));
    let error: WorkspaceGitCredentialError | undefined;
    try {
      await service.issueCredential(input());
    } catch (value) {
      error = value as WorkspaceGitCredentialError;
    }
    expect(error?.statusCode).to.equal(403);
    expect(error?.code).to.equal("github_authorization_required");
  });

  for (const change of ["stopped", "expired", "generation replaced"]) {
    it(`refuses late Git credential publication when Run authority is ${change} during resolution`, async () => {
      const entered = deferred<void>();
      const credential = deferred<GitHubInteractiveCredential>();
      githubCredentials.resolve.callsFake(() => { entered.complete(undefined); return credential.promise; });
      const outcome = service.issueCredential(input()).then(
        value => ({ value }), (error: unknown) => ({ error }),
      );
      await entered.promise;
      sinon.assert.calledOnceWithExactly(workspaceRuns.verifyRunTokenAndGetRun, "run-token");
      workspaceRuns.verifyRunTokenAndGetRun.onSecondCall().rejects(new Error(`Run authority ${change}`));
      credential.complete({ token: "late-synthetic-token", strategy: "oauth" });
      const result = await outcome;
      if (!("error" in result)) throw new Error("Credential unexpectedly published after authority refusal");
      const error = result.error;
      expect(error).to.be.instanceOf(WorkspaceGitCredentialError);
      if (!(error instanceof WorkspaceGitCredentialError)) throw new Error("Expected closed Run authentication error");
      expect(error.statusCode).to.equal(401);
      expect(error.code).to.equal("workspace_run_unauthorized");
      expect(error.message).to.equal("Workspace Run authentication failed");
      sinon.assert.calledTwice(workspaceRuns.verifyRunTokenAndGetRun);
      expect(workspaceRuns.verifyRunTokenAndGetRun.secondCall.args).to.deep.equal(["run-token"]);
    });
  }

  it("pins the original Run token when the caller changes its input during credential resolution", async () => {
    const entered = deferred<void>();
    const credential = deferred<GitHubInteractiveCredential>();
    const request = input();
    githubCredentials.resolve.callsFake(() => { entered.complete(undefined); return credential.promise; });
    const outcome = service.issueCredential(request).then(
      value => ({ value }), (error: unknown) => ({ error }),
    );
    await entered.promise;
    request.runToken = "replacement-synthetic-token";
    workspaceRuns.verifyRunTokenAndGetRun.onSecondCall().callsFake(async token => {
      if (token === "run-token") throw new Error("Original credential superseded");
      return activeRun();
    });
    credential.complete({ token: "late-synthetic-token", strategy: "oauth" });
    const result = await outcome;
    if (!("error" in result)) throw new Error("A replacement token authorized the original pending credential");
    if (!(result.error instanceof WorkspaceGitCredentialError)) throw new Error("Expected closed Run authentication error");
    expect(result.error.statusCode).to.equal(401);
    expect(result.error.code).to.equal("workspace_run_unauthorized");
    expect(workspaceRuns.verifyRunTokenAndGetRun.secondCall.args).to.deep.equal(["run-token"]);
  });

  it("preserves exact scoped credential and expiry after delayed resolution and current Run revalidation", async () => {
    const entered = deferred<void>();
    const credential = deferred<GitHubInteractiveCredential>();
    const expiresAt = new Date("2030-01-01T00:00:00.000Z");
    githubCredentials.resolve.callsFake(() => { entered.complete(undefined); return credential.promise; });
    const outcome = service.issueCredential(input({ purpose: "push" })).then(
      value => ({ value }), (error: unknown) => ({ error }),
    );
    await entered.promise;
    sinon.assert.calledOnceWithExactly(workspaceRuns.verifyRunTokenAndGetRun, "run-token");
    credential.complete({ token: "current-synthetic-token", expiresAt, strategy: "github_app_user" });
    const result = await outcome;
    if ("error" in result) throw result.error;
    expect(result.value).to.deep.equal({ token: "current-synthetic-token", expiresAt });
    sinon.assert.calledTwice(workspaceRuns.verifyRunTokenAndGetRun);
    expect(workspaceRuns.verifyRunTokenAndGetRun.secondCall.args).to.deep.equal(["run-token"]);
    sinon.assert.calledOnceWithExactly(githubCredentials.resolve, {
      userId: "user-1", repository: { owner: "owner", name: "repository" }, operation: "write",
    });
  });

  it("sanitizes unexpected credential failures", async () => {
    githubCredentials.resolve.rejects(new Error("database connection string"));
    await expect(service.issueCredential(input()))
      .to.be.rejectedWith(WorkspaceGitCredentialError, "could not be issued");
  });
});

describe('isolated private clone authorization', () => {
  const intent = { repoUrl: 'https://github.com/owner/private', branch:'main' }, cmd = 'c'.repeat(64);
  const request = { phase:'acquire', runId:'workspace', commandId:cmd, intent };
  const current = {run:{id:'workspace',userId:'user',parentRunId:'parent',generation:3,computerId:'computer',gui:true,durable:true},expiresAt:'2099-01-01T00:00:00Z'};
  function owners() {
    const eligibility = sinon.stub().returns(true);
    const verify = sinon.stub().resolves(current);
    const route = sinon.stub().callsFake(async (query: {payload: {commandId: string; requestHash:string}})=>({status:'running',...query.payload}));
    const provider = sinon.stub().resolves({token:'provider-private',expiresAt:new Date('2099-01-01T00:00:00Z')});
    const service = new WorkspaceGitCredentialAppServiceImpl({verifyIsolatedGitRunnerCredential:verify, verifyRunTokenAndGetRun: async () => current.run, usesIsolatedGit:eligibility,
      withPrivateGuiActivity:async (_run: unknown,_action:string,work:()=>Promise<unknown>)=>work()} as never,
      {resolve:provider} as never,{invoke:route} as never);

    return {service,verify,route,provider,eligibility};
  }
  it('refuses the clone for an old placement and the legacy credential route for an opted-in placement',async()=>{
    const {service,route,provider,eligibility}=owners();
    eligibility.returns(false);
    await expect(service.authorizeIsolatedClone('runner',request)).to.be.rejectedWith(WorkspaceGitCredentialError);
    sinon.assert.notCalled(provider); sinon.assert.notCalled(route);
    eligibility.returns(true);
    await expect(service.issueCredential({runToken:'runner',runId:'workspace',purpose:'clone',repoUrl:intent.repoUrl}))
      .to.be.rejectedWith(WorkspaceGitCredentialError);
    sinon.assert.notCalled(provider);
  });
  it('binds an ephemeral local supervisor to generation one and denies older credential formats', async () => {
    const { service, verify, route, provider } = owners();
    const run = { id: 'workspace', userId: 'user', parentRunId: 'parent', runnerProvider: 'docker', durable: false };
    const approval = { ...current, run, localSupervisor: true };
    const nested = { ...request, intent: { ...intent, directory: 'nested/'.repeat(45) + 'repo' } };
    verify.resolves(approval);
    const result = await service.authorizeIsolatedClone('local', nested);
    expect(result.generation).to.equal(1);
    expect(route.firstCall.args[0].workspaceExpectation).to.deep.equal({
      workspaceId: run.id, userId: run.userId, parentRunId: run.parentRunId, generation: 1,
    });
    await expect(service.authorizeIsolatedClone('local', { ...nested, phase: 'deliver', parentRunId: 'parent', generation: 2 }))
      .to.be.rejectedWith(WorkspaceGitCredentialError);
    verify.resolves({ ...approval, localSupervisor: false });
    await expect(service.authorizeIsolatedClone('old', request)).to.be.rejectedWith(WorkspaceGitCredentialError);
    verify.resolves(current);
    await expect(service.authorizeIsolatedClone('machine', nested)).to.be.rejectedWith(WorkspaceGitCredentialError);
    sinon.assert.calledOnce(provider);
  });

  it('refuses publication if profile eligibility changes during resolution',async()=>{
    const {service,eligibility}=owners();
    eligibility.onSecondCall().returns(false);
    await expect(service.authorizeIsolatedClone('runner',request)).to.be.rejectedWith(WorkspaceGitCredentialError);
  });
  it('serves a headless supervisor only through its running journal entry', async () => {
    const { service, verify, route, provider } = owners();
    verify.resolves({ ...current, run: { ...current.run, gui: false } });
    const approval = await service.authorizeIsolatedClone('runner', request);
    expect(approval.token).to.equal('provider-private');
    route.resolves({ status: 'finished', commandId: cmd });
    await expect(service.authorizeIsolatedClone('runner', request)).to.be.rejectedWith(WorkspaceGitCredentialError);
    sinon.assert.calledOnce(provider);
  });
  it('binds both reads to the live command, then returns only a permit for release',async()=>{
    const {service,route,provider}=owners();
    expect((await service.authorizeIsolatedClone('runner',request)).token).to.equal('provider-private');
    const deliver=await service.authorizeIsolatedClone('runner',{...request,phase:'deliver',parentRunId:'parent',generation:3});
    expect(deliver).not.to.have.property('token'); expect(deliver.commandId).to.equal(cmd);
    expect(route.callCount).to.equal(4); expect(provider.lastCall.args[0].operation).to.equal('read');
  });
  it('refuses canceled parent or journal replacement during repository resolution and a revoked repository at delivery',async()=>{
    for (const change of ['cancel','journal','revoke']) {
      const {service,verify,route,provider}=owners();
      if(change==='cancel') verify.onSecondCall().rejects(new Error('parent canceled'));
      if(change==='journal') route.onSecondCall().resolves({status:'outcome_unknown'});
      if(change==='revoke') provider.rejects(new Error('repository denied'));
      await expect(service.authorizeIsolatedClone('runner',{...request,phase:'deliver',parentRunId:'parent',generation:3})).to.be.rejected;
    }
  });
});

describe('isolated remote Git original-command authorization',()=>{
  const intent={repoUrl:'https://github.com/owner/private',cwd:'repo',branch:'main'}, commandId='e'.repeat(64);
  const current={run:{id:'workspace',userId:'owner',parentRunId:'parent',generation:3,computerId:'computer',gui:true,durable:true,
    placement:{profileId:'isolated',profileRevision:'one'}},expiresAt:'2099-01-01T00:00:00Z'};
  function owners(){
    const verify=sinon.stub().resolves(current),route=sinon.stub().callsFake(async(query:{payload:unknown})=>({status:'running',...query.payload as object}));
    const provider=sinon.stub().resolves({token:'provider-private',expiresAt:new Date('2099-01-01T00:00:00Z')});
    const eligibility=sinon.stub().returns(true),activity=sinon.stub().callsFake(async(_run:unknown,_action:string,perform:()=>Promise<unknown>)=>perform());
    const service=new WorkspaceGitCredentialAppServiceImpl({verifyIsolatedGitRunnerCredential:verify,usesIsolatedGit:eligibility,
      withPrivateGuiActivity:activity} as never,{resolve:provider} as never,{invoke:route} as never);
    return {service,verify,route,provider,eligibility,activity};
  }
  it('requests least read/write purpose only for the exact live command and omits token at delivery',async()=>{
    const {service,provider,route}=owners();
    for(const phase of ['read','write','deliver']){
      const result=await service.authorizeIsolatedRemote('runner',{runId:'workspace',commandId,action:'git_push',intent,phase,
        ...(phase==='read'?{}:{parentRunId:'parent',generation:3})});
      expect(result.action).to.equal('git_push');expect(result.phase).to.equal(phase);
      expect(provider.lastCall.args[0].operation).to.equal(phase==='write'?'write':'read');
      expect(result).to.have.property('requestHash');
      if(phase==='deliver')expect(result).not.to.have.property('token');else expect(result.token).to.equal('provider-private');
      expect(route.lastCall.args[0].workspaceExpectation).to.deep.equal({workspaceId:'workspace',parentRunId:'parent',generation:3,userId:'owner'});
    }
  });
  it('refuses malformed phases, foreign parent, replaced journal/owner/placement and revoked control/repository',async()=>{
    const base={runId:'workspace',commandId,action:'git_push',phase:'write',intent,parentRunId:'parent',generation:3};
    for(const mode of ['fetch-write','foreign-parent','journal','owner','placement','control','repository','generation']){
      const {service,verify,route,provider,activity}=owners();let request={...base};
      if(mode==='fetch-write')request={...request,action:'git_fetch'};
      if(mode==='foreign-parent')request={...request,parentRunId:'foreign'};
      if(mode==='journal')route.onSecondCall().resolves({status:'outcome_unknown'});
      if(mode==='owner')verify.onSecondCall().resolves({...current,run:{...current.run,userId:'foreign'}});
      if(mode==='placement')verify.onSecondCall().resolves({...current,run:{...current.run,placement:{profileId:'other',profileRevision:'two'}}});
      if(mode==='generation')verify.onSecondCall().resolves({...current,run:{...current.run,generation:4}});
      if(mode==='control')activity.rejects(new Error('Human control active'));
      if(mode==='repository')provider.rejects(new Error('Repository revoked'));
      await expect(service.authorizeIsolatedRemote('runner',request)).to.be.rejected;
    }
  });
});

function deferred<T>() {
  let complete: (value: T) => void = () => { throw new Error("Deferred fixture is not initialized"); };
  const promise = new Promise<T>(resolve => { complete = resolve; });
  return { promise, complete };
}

function input(overrides: Partial<Parameters<WorkspaceGitCredentialAppServiceImpl["issueCredential"]>[0]> = {}) {
  return {
    runToken: "run-token",
    runId: "run-1",
    purpose: "clone" as const,
    repoUrl: "https://github.com/owner/repository.git",
    ...overrides,
  };
}

function activeRun(): WorkspaceRun {
  return {
    id: "run-1",
    userId: "user-1",
    status: "running",
    runnerImage: "workspace-executor",
    runnerProvider: "kubernetes",
    durable: true,
    createdAt: new Date(),
  };
}
