import { Request, Response } from "express";
import { WorkspaceGitRemoteRequestSchema } from './requests/WorkspaceGitRemoteRequest.js';
import { WorkspaceGitCloneRequestSchema } from './requests/WorkspaceGitCloneRequest.js';
import { inject, injectable } from "inversify";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { WorkspaceTypes } from "../di/types.js";
import {
  type WorkspaceGitCredentialAppService,
  WorkspaceGitCredentialError,
  type WorkspaceGitCredentialPurpose,
} from "../../application/services/WorkspaceGitCredentialAppService.js";
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { WorkspaceArtifactAppService } from '../../application/services/WorkspaceArtifactAppService.js';
import { WorkspaceArtifactError } from '../../application/services/WorkspaceArtifactAppService.js';
import type { ConfigService } from '@gaia-framework/config';
import type { WorkspaceGitCommitPolicyAppService } from '../../application/services/WorkspaceGitCommitPolicyAppService.js';
import { WorkspaceGitCommitPolicyError } from '../../application/services/WorkspaceGitCommitPolicyAppService.js';

@injectable()
export class WorkspacesController {
  constructor(
    @inject(WorkspaceTypes.WorkspaceGitCredentialAppService)
    private readonly workspaceGitCredentials: WorkspaceGitCredentialAppService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(WorkspaceTypes.WorkspaceArtifactAppService)
    private readonly workspaceArtifacts: WorkspaceArtifactAppService,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(WorkspaceTypes.WorkspaceGitCommitPolicyAppService)
    private readonly workspaceGitCommitPolicies: WorkspaceGitCommitPolicyAppService,
  ) { }

  async publishArtifact(req: Request, res: Response): Promise<void> {
    const runToken = this.extractRunToken(req);
    if (!runToken) {
      res.status(401).json({ error: 'Workspace Run authentication failed', code: 'workspace_run_unauthorized' });
      return;
    }
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/vnd.gaia.workspace-artifact') {
      res.status(400).json({ error: 'Workspace artifact content type is required', code: 'invalid_request' });
      return;
    }

    let stagingDirectory: string | undefined;
    let timeoutSignal: AbortSignal | undefined;
    const disconnected = new AbortController();
    req.once('aborted', () => disconnected.abort());
    try {
      const assertedRunId = Array.isArray(req.params.runId) ? req.params.runId[0] ?? '' : req.params.runId;
      await this.workspaceArtifacts.authorizeUpload(runToken, assertedRunId);
      const metadata = this.readArtifactHeaders(req);
      const root = resolve(process.cwd(), '.gaia-staging', 'workspace-artifacts');
      await mkdir(root, { recursive: true, mode: 0o700 });
      await this.removeExpiredStagingDirectories(root);
      stagingDirectory = await mkdtemp(join(root, 'upload-'));
      const stagedFilePath = join(stagingDirectory, randomUUID());
      const hash = createHash('sha256');
      let bytes = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > metadata.length) return callback(new Error('Artifact body exceeds its declared length'));
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      timeoutSignal = AbortSignal.timeout(this.configService.getOptionalNumber('workspace-executor.artifacts.uploadTimeoutMs') ?? 120_000);
      const uploadSignal = AbortSignal.any([timeoutSignal, disconnected.signal]);
      await pipeline(req, meter, createWriteStream(stagedFilePath, { flags: 'wx', mode: 0o600 }), { signal: uploadSignal });
      if (bytes !== metadata.length || hash.digest('hex') !== metadata.hash) {
        throw new WorkspaceArtifactError('invalid_workspace_artifact', 422, 'Artifact body does not match its declared metadata');
      }
      const artifact = await this.workspaceArtifacts.publish({
        runToken,
        assertedRunId,
        artifactPath: metadata.path,
        displayName: metadata.displayName,
        declaredMimeType: metadata.mimeType,
        declaredLength: metadata.length,
        declaredHash: metadata.hash,
        stagedFilePath,
        abortSignal: uploadSignal,
      });
      res.status(201).json(artifact);
    } catch (error) {
      if (timeoutSignal?.aborted) {
        res.status(504).json({
          error: 'Workspace artifact upload timed out',
          code: 'workspace_artifact_upload_timeout',
          retryable: true,
        });
      } else if (disconnected.signal.aborted) {
        return;
      } else if (error instanceof WorkspaceArtifactError) {
        res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
          ...(error.statusCode === 503 ? { retryable: true } : {}),
        });
      } else {
        this.loggerService.warn('Workspace artifact request failed', { category: 'invalid_transport' });
        res.status(400).json({ error: 'Workspace artifact request is invalid', code: 'invalid_request' });
      }
    } finally {
      if (stagingDirectory) await rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private extractRunToken(req: Request): string | undefined {
    const auth = req.headers.authorization;
    if (!auth) return undefined;
    const match = /^Bearer ([^\s]+)$/.exec(auth);
    return match?.[1];
  }

  async authorizeIsolatedRemote(req: Request, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');

    const token = this.extractRunToken(req);
    if (!token) {
      res.status(401).json({ code: 'workspace_run_unauthorized', error: 'Run credential required' });
      return;
    }

    const parsed = WorkspaceGitRemoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'remote_git_unavailable', error: 'Invalid isolated remote Git request' });
      return;
    }

    try {
      if (!this.workspaceGitCredentials.authorizeIsolatedRemote) throw new Error('Remote Git unavailable');

      const result = await this.workspaceGitCredentials.authorizeIsolatedRemote(token, parsed.data);
      res.json(result);
    } catch (error) {
      const status = error instanceof WorkspaceGitCredentialError ? error.statusCode : 403;
      this.logCredentialFailure('remote_git_unavailable', status, { purpose: parsed.data.phase === 'write' ? 'push' : 'clone' });
      res.status(status).json({ code: 'remote_git_unavailable', error: 'Isolated remote Git refused' });
    }
  }

  async authorizeIsolatedClone(req: Request, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');

    const token = this.extractRunToken(req);
    if (!token) {
      res.status(401).json({ code: 'workspace_run_unauthorized', error: 'Run credential required' });
      return;
    }

    const parsed = WorkspaceGitCloneRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'clone_unavailable', error: 'Isolated clone refused' });
      return;
    }

    try {
      if (!this.workspaceGitCredentials.authorizeIsolatedClone) throw new Error('Clone unavailable');

      const result = await this.workspaceGitCredentials.authorizeIsolatedClone(token, parsed.data);
      res.json(result);
    } catch (error) {
      const status = error instanceof WorkspaceGitCredentialError ? error.statusCode : 403;
      this.logCredentialFailure('clone_unavailable', status, { purpose: 'clone' });
      res.status(status).json({ code: 'clone_unavailable', error: 'Isolated clone refused' });
    }
  }

  async mintGithubToken(req: Request, res: Response) {
    try {
      const runToken = this.extractRunToken(req);
      if (!runToken) {
        res.status(401).json({
          error: "Workspace Run authentication failed",
          code: "workspace_run_unauthorized",
        });
        return;
      }

      const body = isRequestBody(req.body) ? req.body : {};
      const { purpose, repoUrl, runId } = body;
      if (!isCredentialPurpose(purpose) || typeof repoUrl !== "string" || typeof runId !== "string") {
        res.status(400).json({
          error: "A valid purpose, repository URL, and Run ID are required",
          code: "invalid_request",
        });
        return;
      }

      const credential = await this.workspaceGitCredentials.issueCredential({
        runToken,
        runId,
        purpose,
        repoUrl,
      });
      res.json(credential);
    } catch (error) {
      if (error instanceof WorkspaceGitCredentialError) {
        this.logCredentialFailure(error.code, error.statusCode, req.body);
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      this.logCredentialFailure("github_credential_unavailable", 500, req.body);
      res.status(500).json({
        error: "A GitHub credential could not be issued",
        code: "github_credential_unavailable",
      });
    }
  }

  async resolveGithubCommitPolicy(req: Request, res: Response): Promise<void> {
    try {
      const runToken = this.extractRunToken(req);
      if (!runToken) {
        res.status(401).json({
          error: "Workspace Run authentication failed",
          code: "workspace_run_unauthorized",
        });
        return;
      }
      const body = isRequestBody(req.body) ? req.body : {};
      if (typeof body.repoUrl !== "string" || typeof body.runId !== "string") {
        res.status(400).json({
          error: "A valid repository URL and Run ID are required",
          code: "invalid_request",
        });
        return;
      }
      res.json(await this.workspaceGitCommitPolicies.resolvePolicy({
        runToken,
        runId: body.runId,
        repoUrl: body.repoUrl,
      }));
    } catch (error) {
      if (error instanceof WorkspaceGitCommitPolicyError) {
        this.logCommitPolicyFailure(error.code, error.statusCode);
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      this.logCommitPolicyFailure("github_commit_identity_unavailable", 500);
      res.status(500).json({
        error: "GitHub commit identity is unavailable",
        code: "github_commit_identity_unavailable",
      });
    }
  }

  private logCredentialFailure(code: string, statusCode: number, body: unknown): void {
    const purpose = isRequestBody(body) && isCredentialPurpose(body.purpose)
      ? body.purpose
      : "unknown";
    this.loggerService.error("Workspace Git credential request failed", {
      category: statusCode >= 500 ? "issuance_failure" : "request_rejected",
      code,
      purpose,
      statusCode,
    });
  }

  private logCommitPolicyFailure(code: string, statusCode: number): void {
    this.loggerService.error("Workspace Git commit policy request failed", {
      category: statusCode >= 500 ? "resolution_failure" : "request_rejected",
      code,
      statusCode,
    });
  }

  private readArtifactHeaders(req: Request): {
    path: string;
    displayName?: string;
    mimeType: string;
    length: number;
    hash: string;
  } {
    const encodedPath = this.singleHeader(req, 'x-gaia-artifact-path');
    const encodedDisplayName = this.singleHeader(req, 'x-gaia-artifact-display-name', false);
    const mimeType = this.singleHeader(req, 'x-gaia-artifact-mime');
    const length = Number(this.singleHeader(req, 'x-gaia-artifact-length'));
    const hash = this.singleHeader(req, 'x-gaia-artifact-sha256').toLowerCase();
    const maxFileBytes = this.configService.getOptionalNumber('workspace-executor.artifacts.maxFileBytes') ?? 104_857_600;
    if (!Number.isSafeInteger(length) || length <= 0 || length > maxFileBytes || !/^[a-f0-9]{64}$/.test(hash)) {
      throw new WorkspaceArtifactError('invalid_workspace_artifact', 422, 'Artifact metadata is invalid');
    }
    try {
      return {
        path: decodeURIComponent(encodedPath),
        displayName: encodedDisplayName ? decodeURIComponent(encodedDisplayName) : undefined,
        mimeType,
        length,
        hash,
      };
    } catch {
      throw new WorkspaceArtifactError('invalid_workspace_artifact', 422, 'Artifact metadata is invalid');
    }
  }

  private singleHeader(req: Request, name: string, required = true): string {
    const value = req.headers[name];
    if (Array.isArray(value) || (required && !value) || (typeof value === 'string' && value.length > 512)) {
      throw new WorkspaceArtifactError('invalid_workspace_artifact', 422, 'Artifact metadata is invalid');
    }
    return typeof value === 'string' ? value : '';
  }

  private async removeExpiredStagingDirectories(root: string): Promise<void> {
    const cutoff = Date.now() - (this.configService.getOptionalNumber('workspace-executor.artifacts.stagingRetentionMs') ?? 86_400_000);
    const entries = await readdir(root, { withFileTypes: true });
    await Promise.all(entries
      .filter(entry => entry.isDirectory() && entry.name.startsWith('upload-'))
      .map(async entry => {
        const target = join(root, entry.name);
        const metadata = await stat(target).catch(() => undefined);
        if (metadata && metadata.mtimeMs < cutoff) await rm(target, { recursive: true, force: true });
      }));
  }
}

function isCredentialPurpose(value: unknown): value is WorkspaceGitCredentialPurpose {
  return value === "clone" || value === "push";
}

function isRequestBody(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
