import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import {
  RuntimeExecutionError,
  type RuntimeExecutionRequest,
  type RuntimeExecutionResult,
  type RuntimeType,
} from '../../../../../../domain/models/runtime/RuntimeExecution.js';
import type { LoggerService } from '../../../../../../domain/ports/services/LoggerService.js';
import type { RuntimeExecutionBackend } from '../../../../../../domain/ports/services/runtime/RuntimeExecutionBackend.js';
import type { RuntimeOutputPublisher } from '../../../../../../domain/ports/services/runtime/RuntimeOutputPublisher.js';
import CoreTypes from '../../../../../di/types.js';
import { AzureContainerInstanceService } from '../../../../../services/compute/azure/AzureContainerInstanceService.js';
import type { FileShareService } from '../../../../../services/storage/azure/AzureFileShareService.js';
import { readNotebookOutput } from '../jupyter/readNotebookOutput.js';

interface ACIStagingPaths {
  root: string;
  input: string;
  internal: string;
  output: string;
}

interface ACIExecutionResult {
  exitCode: number;
  logs: string;
}

@injectable()
export class ACIRuntimeExecutor implements RuntimeExecutionBackend {
  private readiness?: { expiresAt: number; check: Promise<void> };
  constructor(
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.FileShareService) private readonly fileShares: FileShareService,
    @inject(CoreTypes.AzureContainerInstanceService) private readonly containers: AzureContainerInstanceService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RuntimeOutputPublisher) private readonly outputPublisher: RuntimeOutputPublisher,
  ) {}

  async execute(request: RuntimeExecutionRequest): Promise<RuntimeExecutionResult> {
    request.abortSignal?.throwIfAborted();
    const startedAt = Date.now();
    const shareName = `gaia-runtime-${randomUUID().replaceAll('-', '').slice(0, 32)}`;
    const staging = await this.createStagingPaths(request.runtimeType);
    let groupName: string | undefined;
    try {
      await this.writeInput(request.runtimeType, request.input, staging.input);
      const expiresAt = new Date(Date.now() + this.timeoutMs() + 300_000);
      await this.prepareShare(shareName, expiresAt, request.runtimeType, staging.input);
      const created = await this.containers.executeCommandInNewContainer({
        command: this.command(request.runtimeType),
        imageName: this.config.getString(`runtimeExecutor.aci.images.${request.runtimeType}`),
        shareName,
        subnetResourceId: this.config.getString('runtimeExecutor.aci.subnetResourceId'),
        memoryInGB: this.config.getNumber('runtimeExecutor.docker.memoryMb') / 1024,
        cpu: this.config.getNumber('runtimeExecutor.docker.cpus'),
        expiresAt,
        abortSignal: request.abortSignal,
      });
      groupName = created.containerGroupName;
      const execution = await this.waitForExecution(created, request.abortSignal);
      if (request.runtimeType === 'python') {
        await this.fileShares.downloadNotebook(shareName, staging.internal, this.config.getNumber('runtimeExecutor.maxStdoutBytes') * 2, request.abortSignal);
      }
      const output = await this.resolveProcessOutput(request.runtimeType, staging.internal, execution);
      await this.fileShares.downloadOutputs(shareName, staging.output, {
        maxFiles: this.config.getNumber('runtimeExecutor.outputs.maxFiles'),
        maxFileBytes: this.config.getNumber('runtimeExecutor.outputs.maxFileBytes'),
        maxTotalBytes: this.config.getNumber('runtimeExecutor.outputs.maxTotalBytes'),
      }, request.abortSignal);
      const outputs = await this.outputPublisher.publish({
        outputDirectory: staging.output, userId: request.userId, runId: request.runId, abortSignal: request.abortSignal,
      });
      this.logger.info('[RuntimeExecutor] Execution completed', {
        mode: 'aci', runtimeType: request.runtimeType, durationMs: Date.now() - startedAt,
        outcome: execution.exitCode === 0 ? 'completed' : 'nonzero_exit', outputCount: outputs.length,
      });
      return {
        runtimeType: request.runtimeType,
        exitCode: execution.exitCode,
        stdout: output.stdout,
        ...(output.stderr ? { stderr: output.stderr } : {}),
        outputs,
      };
    } catch (cause) {
      if (cause instanceof RuntimeExecutionError) throw cause;
      if (request.abortSignal?.aborted) throw new RuntimeExecutionError('runtime_cancelled', 'Runtime execution was cancelled');
      throw new RuntimeExecutionError('runtime_execution_failed', 'Runtime execution failed', {
        cause: cause instanceof Error ? cause : undefined,
      });
    } finally {
      if (groupName) await this.containers.deleteContainerInstance(groupName).catch(() => {
        this.logger.warn('[RuntimeExecutor] Execution cleanup was deferred', { mode: 'aci', category: 'container_group' });
      });
      await this.fileShares.deleteFileShare(shareName).catch(() => {
        this.logger.warn('[RuntimeExecutor] Execution cleanup was deferred', { mode: 'aci', category: 'file_share' });
      });
      await rm(staging.root, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async checkReadiness(): Promise<void> {
    if (this.readiness && this.readiness.expiresAt > Date.now()) return this.readiness.check;
    const check = this.performReadinessCheck();
    this.readiness = { expiresAt: Date.now() + 60_000, check };
    try { await check; } catch (cause) { this.readiness = undefined; throw cause; }
  }

  private async performReadinessCheck(): Promise<void> {
    const shareName = `gaia-runtime-probe-${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    try {
      await this.fileShares.createFileShare(shareName, {
        gaiaexecutionexpiresat: new Date(Date.now() + 60_000).toISOString(),
      });
    } finally {
      await this.fileShares.deleteFileShare(shareName).catch(() => {
        this.logger.warn('[RuntimeExecutor] Readiness share cleanup was deferred', { mode: 'aci' });
      });
    }
  }

  async reconcileStaleExecutions(): Promise<void> {
    await this.containers.deleteExpiredRuntimeContainerGroups(new Date());
    await this.fileShares.deleteExpiredRuntimeShares(new Date());
  }

  private async writeInput(runtimeType: RuntimeType, input: string, path: string): Promise<void> {
    let content = input;
    if (runtimeType === 'python') {
      content = JSON.stringify({
        cells: [{ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: [input] }],
        metadata: {}, nbformat: 4, nbformat_minor: 4,
      });
    }
    await writeFile(path, content, { mode: 0o600 });
  }

  private async createStagingPaths(runtimeType: RuntimeType): Promise<ACIStagingPaths> {
    const root = await mkdtemp(join(tmpdir(), 'gaia-runtime-aci-'));
    const paths = {
      root,
      input: join(root, this.inputFileName(runtimeType)),
      internal: join(root, 'internal'),
      output: join(root, 'output'),
    };
    await Promise.all([mkdir(paths.internal, { mode: 0o700 }), mkdir(paths.output, { mode: 0o700 })]);
    return paths;
  }

  private async prepareShare(
    shareName: string,
    expiresAt: Date,
    runtimeType: RuntimeType,
    inputPath: string,
  ): Promise<void> {
    await this.fileShares.createFileShare(shareName, { gaiaexecutionexpiresat: expiresAt.toISOString() });
    await Promise.all(['input', 'internal', 'output'].map(directory => this.fileShares.createDirectory(shareName, directory)));
    await this.fileShares.uploadFile(shareName, `input/${this.inputFileName(runtimeType)}`, inputPath);
  }

  private async waitForExecution(
    created: { containerGroupName: string; containerName: string },
    abortSignal?: AbortSignal,
  ): Promise<ACIExecutionResult> {
    let exitCode: number;
    try {
      exitCode = await this.containers.waitForContainerTermination(
        created.containerGroupName,
        created.containerName,
        this.timeoutMs(),
        abortSignal,
      );
    } catch (cause) {
      if (abortSignal?.aborted) throw new RuntimeExecutionError('runtime_cancelled', 'Runtime execution was cancelled');
      if (cause instanceof Error && cause.message === 'runtime_timeout') {
        throw new RuntimeExecutionError('runtime_timeout', 'Runtime execution timed out');
      }
      throw cause;
    }
    const rawLogs = await this.containers.listContainerLogs(created.containerGroupName, created.containerName);
    const stream = exitCode === 0 ? 'stdout' : 'stderr';
    const limitKey = exitCode === 0 ? 'runtimeExecutor.maxStdoutBytes' : 'runtimeExecutor.maxStderrBytes';
    return { exitCode, logs: this.bound(rawLogs, this.config.getNumber(limitKey), stream) };
  }

  private async resolveProcessOutput(
    runtimeType: RuntimeType,
    internalDirectory: string,
    execution: ACIExecutionResult,
  ): Promise<{ stdout: string; stderr: string }> {
    if (runtimeType === 'python') {
      return {
        stdout: await readNotebookOutput(internalDirectory, this.config.getNumber('runtimeExecutor.maxStdoutBytes'), execution.exitCode),
        stderr: execution.exitCode === 0 ? '' : execution.logs,
      };
    }
    if (execution.exitCode === 0) return { stdout: execution.logs, stderr: '' };
    return { stdout: '', stderr: execution.logs };
  }

  private inputFileName(runtimeType: RuntimeType): string {
    if (runtimeType === 'python') return 'notebook.ipynb';
    return runtimeType === 'node' ? 'script.js' : 'script.sh';
  }

  private command(runtimeType: RuntimeType): string[] {
    if (runtimeType === 'python') return ['/usr/bin/env', 'jupyter', 'nbconvert', '--to', 'notebook', '--execute', '/runtime/input/notebook.ipynb', '--output', 'executed.ipynb', '--output-dir', '/runtime/internal'];
    if (runtimeType === 'node') return ['/usr/bin/env', 'node', '/runtime/input/script.js'];
    return ['/usr/bin/env', 'bash', '/runtime/input/script.sh'];
  }

  private bound(value: string | undefined, limit: number, stream: 'stdout' | 'stderr'): string {
    const content = value ?? '';
    if (Buffer.byteLength(content) > limit) throw new RuntimeExecutionError('runtime_resource_limit', `Runtime ${stream} exceeded its limit`);
    return content;
  }

  private timeoutMs(): number { return this.config.getNumber('runtimeExecutor.timeoutMs'); }
}
