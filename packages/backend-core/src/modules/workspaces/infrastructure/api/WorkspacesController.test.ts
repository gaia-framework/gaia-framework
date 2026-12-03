import { expect } from "chai";
import nodeMocksHttp from "node-mocks-http";
import sinon from "sinon";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { WorkspaceGitCredentialAppService } from "../../application/services/WorkspaceGitCredentialAppService.js";
import { WorkspaceGitCredentialError } from "../../application/services/WorkspaceGitCredentialAppService.js";
import { WorkspacesController } from "./WorkspacesController.js";
import type { WorkspaceArtifactAppService } from '../../application/services/WorkspaceArtifactAppService.js';
import { WorkspaceArtifactError } from '../../application/services/WorkspaceArtifactAppService.js';
import type { WorkspaceGitCommitPolicyAppService } from '../../application/services/WorkspaceGitCommitPolicyAppService.js';
import type { ConfigService } from '@gaia-framework/config';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import type { Request } from 'express';

describe("WorkspacesController", () => {
  let sandbox: sinon.SinonSandbox;
  let credentials: sinon.SinonStubbedInstance<WorkspaceGitCredentialAppService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let controller: WorkspacesController;
  let artifacts: sinon.SinonStubbedInstance<WorkspaceArtifactAppService>;
  let commitPolicies: sinon.SinonStubbedInstance<WorkspaceGitCommitPolicyAppService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    credentials = {
      issueCredential: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<WorkspaceGitCredentialAppService>;
    logger = {
      debug: sandbox.stub(),
      error: sandbox.stub(),
      info: sandbox.stub(),
      warn: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
    artifacts = {
      authorizeUpload: sandbox.stub().resolves(),
      publish: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<WorkspaceArtifactAppService>;
    commitPolicies = {
      resolvePolicy: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<WorkspaceGitCommitPolicyAppService>;
    const config = {
      getOptionalNumber: sandbox.stub(),
    } as unknown as ConfigService;
    controller = new WorkspacesController(credentials, logger, artifacts, config, commitPolicies);
  });

  afterEach(() => sandbox.restore());

  it("forwards the compatible request and response contract", async () => {
    const expiresAt = new Date("2026-08-15T18:00:00.000Z");
    credentials.issueCredential.resolves({ token: "credential", expiresAt });
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer run-token" },
      body: { purpose: "clone", repoUrl: "https://github.com/owner/repo", runId: "run-1" },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.mintGithubToken(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSONData()).to.deep.equal({ token: "credential", expiresAt: expiresAt.toISOString() });
    sinon.assert.notCalled(logger.error);
    sinon.assert.calledOnceWithExactly(credentials.issueCredential, {
      runToken: "run-token",
      purpose: "clone",
      repoUrl: "https://github.com/owner/repo",
      runId: "run-1",
    });
  });

  it("rejects malformed requests before invoking the use case", async () => {
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer run-token" },
      body: { purpose: "delete", repoUrl: "https://github.com/owner/repo", runId: "run-1" },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.mintGithubToken(req, res);

    expect(res.statusCode).to.equal(400);
    sinon.assert.notCalled(credentials.issueCredential);
  });

  it("rejects an absent request body as invalid input", async () => {
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer run-token" },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.mintGithubToken(req, res);

    expect(res.statusCode).to.equal(400);
    expect(res._getJSONData().code).to.equal("invalid_request");
    sinon.assert.notCalled(credentials.issueCredential);
  });

  it("rejects malformed bearer credentials", async () => {
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer run-token trailing-value" },
      body: { purpose: "clone", repoUrl: "https://github.com/owner/repo", runId: "run-1" },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.mintGithubToken(req, res);

    expect(res.statusCode).to.equal(401);
    expect(res._getJSONData().code).to.equal("workspace_run_unauthorized");
    sinon.assert.notCalled(credentials.issueCredential);
  });

  it("returns only the sanitized application error", async () => {
    credentials.issueCredential.rejects(new WorkspaceGitCredentialError(
      500,
      "github_credential_unavailable",
      "A GitHub credential could not be issued",
      { cause: new Error("provider private key details") },
    ));
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer run-token" },
      body: { purpose: "push", repoUrl: "https://github.com/owner/repo", runId: "run-1" },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.mintGithubToken(req, res);

    expect(res.statusCode).to.equal(500);
    expect(res._getJSONData()).to.deep.equal({
      error: "A GitHub credential could not be issued",
      code: "github_credential_unavailable",
    });
    expect(res._getData()).not.to.include("private key");
    sinon.assert.calledOnceWithExactly(logger.error, "Workspace Git credential request failed", {
      category: "issuance_failure",
      code: "github_credential_unavailable",
      purpose: "push",
      statusCode: 500,
    });
  });

  it("returns the internal commit policy without exposing a credential", async () => {
    commitPolicies.resolvePolicy.resolves({
      author: { name: "mygaia[bot]", email: "99+mygaia[bot]@users.noreply.github.com" },
      committer: { name: "mygaia[bot]", email: "99+mygaia[bot]@users.noreply.github.com" },
      coAuthor: { name: "example-user", email: "7+example-user@users.noreply.github.com" },
      provenance: { runId: "native-run-1" },
    });
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer run-token" },
      body: { repoUrl: "https://github.com/gaia/repo", runId: "workspace-1" },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.resolveGithubCommitPolicy(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSONData()).not.to.have.property("token");
    sinon.assert.calledOnceWithExactly(commitPolicies.resolvePolicy, {
      runToken: "run-token", repoUrl: "https://github.com/gaia/repo", runId: "workspace-1",
    });
  });

  it("logs an unexpected failure without request or provider secrets", async () => {
    credentials.issueCredential.rejects(new Error(
      "token=provider-secret repo=https://github.com/private-owner/private-repo run=run-1",
    ));
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: "Bearer run-token" },
      body: { purpose: "clone", repoUrl: "https://github.com/private-owner/private-repo", runId: "run-1" },
    });
    const res = nodeMocksHttp.createResponse();

    await controller.mintGithubToken(req, res);

    expect(res.statusCode).to.equal(500);
    sinon.assert.calledOnceWithExactly(logger.error, "Workspace Git credential request failed", {
      category: "issuance_failure",
      code: "github_credential_unavailable",
      purpose: "clone",
      statusCode: 500,
    });
    const serializedLog = JSON.stringify(logger.error.firstCall.args);
    expect(serializedLog).not.to.include("provider-secret");
    expect(serializedLog).not.to.include("private-owner");
    expect(serializedLog).not.to.include("run-1");
  });

  it('stages and verifies a streamed artifact before publishing it', async () => {
    const body = Buffer.from('{"ok":true}');
    artifacts.publish.callsFake(async input => {
      expect(await readFile(input.stagedFilePath)).to.deep.equal(body);
      expect(input).to.include({
        runToken: 'run-token',
        assertedRunId: 'workspace-1',
        artifactPath: 'artifacts/result.json',
        displayName: 'Result',
        declaredMimeType: 'application/json',
        declaredLength: body.length,
      });
      return {
        mediaId: 'media-1', path: 'artifacts/result.json', fileName: 'Result', mimeType: 'application/json',
        fileSize: body.length, contentHash: createHash('sha256').update(body).digest('hex'), publishedAt: new Date(),
      };
    });
    const requestStream = new PassThrough();
    const req = requestStream as unknown as Request;
    req.headers = {
      authorization: 'Bearer run-token',
      'content-type': 'application/vnd.gaia.workspace-artifact',
      'x-gaia-artifact-path': encodeURIComponent('artifacts/result.json'),
      'x-gaia-artifact-display-name': encodeURIComponent('Result'),
      'x-gaia-artifact-mime': 'application/json',
      'x-gaia-artifact-length': String(body.length),
      'x-gaia-artifact-sha256': createHash('sha256').update(body).digest('hex'),
    };
    req.params = { runId: 'workspace-1' };
    const res = nodeMocksHttp.createResponse();

    const publication = controller.publishArtifact(req, res);
    requestStream.end(body);
    await publication;

    expect(res.statusCode).to.equal(201);
    expect(res._getJSONData()).to.include({ mediaId: 'media-1', path: 'artifacts/result.json' });
    sinon.assert.calledOnce(artifacts.publish);
    sinon.assert.calledOnceWithExactly(artifacts.authorizeUpload, 'run-token', 'workspace-1');
    sinon.assert.callOrder(artifacts.authorizeUpload, artifacts.publish);
  });

  for (const [statusCode, code, message] of [
    [401, 'workspace_run_unauthorized', 'Workspace Run authentication failed'],
    [403, 'workspace_run_mismatch', 'Workspace Run authority does not match'],
    [503, 'workspace_run_authorization_unavailable', 'Workspace Run authorization is temporarily unavailable'],
  ] as const) {
    it(`rejects upload authority with ${statusCode} before body consumption or staging cleanup`, async () => {
      artifacts.authorizeUpload.rejects(new WorkspaceArtifactError(code, statusCode, message));
      const prune = sandbox.stub(controller as unknown as { removeExpiredStagingDirectories(root: string): Promise<void> },
        'removeExpiredStagingDirectories').resolves();
      const requestStream = new PassThrough();
      const req = requestStream as unknown as Request;
      req.headers = { authorization: 'Bearer invalid-or-unavailable', 'content-type': 'application/vnd.gaia.workspace-artifact' };
      req.params = { runId: 'workspace-1' };
      const body = Buffer.from('never consume unauthenticated bytes');
      requestStream.end(body);
      const res = nodeMocksHttp.createResponse();
      await controller.publishArtifact(req, res);
      expect(res.statusCode).to.equal(statusCode);
      expect(res._getJSONData()).to.deep.equal({ error: message, code, ...(statusCode === 503 ? { retryable: true } : {}) });
      expect(requestStream.readableLength).to.equal(body.length);
      expect(requestStream.listenerCount('data')).to.equal(0);
      sinon.assert.notCalled(prune);
      sinon.assert.notCalled(artifacts.publish);
      requestStream.destroy();
    });
  }

  it('returns a typed retryable failure when an artifact upload times out', async () => {
    const timeoutConfig = {
      getOptionalNumber: sandbox.stub().callsFake((key: string) => (
        key === 'workspace-executor.artifacts.uploadTimeoutMs' ? 1 : undefined
      )),
    } as unknown as ConfigService;
    const timeoutController = new WorkspacesController(credentials, logger, artifacts, timeoutConfig, commitPolicies);
    const requestStream = new PassThrough();
    const req = requestStream as unknown as Request;
    req.headers = {
      authorization: 'Bearer run-token',
      'content-type': 'application/vnd.gaia.workspace-artifact',
      'x-gaia-artifact-path': encodeURIComponent('artifacts/result.json'),
      'x-gaia-artifact-mime': 'application/json',
      'x-gaia-artifact-length': '11',
      'x-gaia-artifact-sha256': 'a'.repeat(64),
    };
    req.params = { runId: 'workspace-1' };
    const res = nodeMocksHttp.createResponse();
    const delayedBody = setTimeout(() => requestStream.end(Buffer.from('{"ok":true}')), 25);

    await timeoutController.publishArtifact(req, res);
    clearTimeout(delayedBody);

    expect(res._getJSONData()).to.deep.equal({
      error: 'Workspace artifact upload timed out',
      code: 'workspace_artifact_upload_timeout',
      retryable: true,
    });
    expect(res.statusCode).to.equal(504);
    sinon.assert.notCalled(artifacts.publish);
  });
});
