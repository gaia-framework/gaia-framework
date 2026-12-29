import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chown, mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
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
import { readNotebookOutput } from '../jupyter/readNotebookOutput.js';

interface ProcessResult { exitCode: number; stdout: string; stderr: string }

const RUNTIME_IMAGE_UID = 10_001;
const RUNTIME_IMAGE_GID = 10_001;

export function resolveDockerRuntimeUser(uid?: number, gid?: number): string | undefined {
  if (uid === undefined || gid === undefined || uid === 0) return undefined;
  return `${uid}:${gid}`;
}

export function resolveDockerExecutable(
  candidates = dockerExecutableCandidates(),
  exists: (path: string) => boolean = existsSync,
): string {
  const executable = candidates.find(candidate => exists(candidate));
  if (!executable) {
    throw new RuntimeExecutionError('runtime_unavailable', 'Docker runtime is unavailable');
  }
  return executable;
}

function dockerExecutableCandidates(): string[] {
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles ?? String.raw`C:\Program Files`;
    return [join(programFiles, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe')];
  }
  if (process.platform === 'darwin') {
    return [
      '/usr/local/bin/docker',
      '/opt/homebrew/bin/docker',
      '/Applications/Docker.app/Contents/Resources/bin/docker',
    ];
  }
  return ['/usr/bin/docker', '/usr/local/bin/docker'];
}

export interface DockerRunArgumentsInput {
  containerName: string;
  expiresAt: string;
  networkMode: 'none';
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
  tmpfsMb: number;
  inputPath: string;
  inputTarget: string;
  internalDirectory: string;
  outputDirectory: string;
  user?: string;
  image: string;
  command: string[];
}

export function buildDockerRunArguments(input: DockerRunArgumentsInput): string[] {
  const args = [
    'run', '--rm', '--name', input.containerName,
    '--label', 'gaia.execution.kind=runtime', '--label', `gaia.execution.expiresAt=${input.expiresAt}`,
    '--read-only', '--network', input.networkMode,
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--memory', `${input.memoryMb}m`, '--cpus', String(input.cpus),
    '--pids-limit', String(input.pidsLimit),
    '--tmpfs', `/tmp:rw,nosuid,nodev,noexec,size=${input.tmpfsMb}m`,
    '--env', 'HOME=/tmp/home', '--env', 'JUPYTER_RUNTIME_DIR=/tmp/jupyter-runtime',
    '--env', 'IPYTHONDIR=/tmp/ipython', '--env', 'MPLCONFIGDIR=/tmp/matplotlib',
    '--mount', `type=bind,source=${input.inputPath},target=${input.inputTarget},readonly`,
    '--mount', `type=bind,source=${input.internalDirectory},target=/runtime/internal`,
    '--mount', `type=bind,source=${input.outputDirectory},target=/runtime/output`,
  ];
  if (input.user) args.push('--user', input.user);
  args.push(input.image, ...input.command);
  return args;
}

@injectable()
export class DockerRuntimeExecutor implements RuntimeExecutionBackend {
  private readiness?: { expiresAt: number; check: Promise<void> };
  private dockerExecutablePath?: string;
  constructor(
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RuntimeOutputPublisher) private readonly outputPublisher: RuntimeOutputPublisher,
  ) {}

  async execute(request: RuntimeExecutionRequest): Promise<RuntimeExecutionResult> {
    request.abortSignal?.throwIfAborted();
    const startedAt = Date.now();
    const executionId = randomUUID();
    const containerName = `gaia-runtime-${executionId}`;
    const root = await mkdtemp(join(tmpdir(), 'gaia-runtime-'));
    const inputDirectory = join(root, 'input');
    const internalDirectory = join(root, 'internal');
    const outputDirectory = join(root, 'output');
    await Promise.all([
      mkdir(inputDirectory, { mode: 0o700 }),
      mkdir(internalDirectory, { mode: 0o700 }),
      mkdir(outputDirectory, { mode: 0o700 }),
    ]);

    try {
      const prepared = await this.prepareInput(request.runtimeType, request.input, inputDirectory);
      await this.prepareBindMountOwnership([
        prepared.inputPath,
        internalDirectory,
        outputDirectory,
      ]);
      const result = await this.runContainer({
        containerName,
        runtimeType: request.runtimeType,
        inputPath: prepared.inputPath,
        inputTarget: prepared.inputTarget,
        internalDirectory,
        outputDirectory,
        command: prepared.command,
        abortSignal: request.abortSignal,
      });
      const stdout = request.runtimeType === 'python'
        ? await readNotebookOutput(internalDirectory, this.config.getNumber('runtimeExecutor.maxStdoutBytes'), result.exitCode)
        : result.stdout;
      const outputs = await this.outputPublisher.publish({
        outputDirectory,
        userId: request.userId,
        runId: request.runId,
        abortSignal: request.abortSignal,
      });
      this.logger.info('[RuntimeExecutor] Execution completed', {
        mode: 'docker', runtimeType: request.runtimeType, durationMs: Date.now() - startedAt,
        outcome: result.exitCode === 0 ? 'completed' : 'nonzero_exit', outputCount: outputs.length,
      });
      return {
        runtimeType: request.runtimeType,
        exitCode: result.exitCode,
        stdout,
        ...(result.stderr ? { stderr: result.stderr } : {}),
        outputs,
      };
    } catch (cause) {
      if (cause instanceof RuntimeExecutionError) throw cause;
      if (request.abortSignal?.aborted) {
        throw new RuntimeExecutionError('runtime_cancelled', 'Runtime execution was cancelled', {
          cause: cause instanceof Error ? cause : undefined,
        });
      }
      throw new RuntimeExecutionError('runtime_execution_failed', 'Runtime execution failed', {
        cause: cause instanceof Error ? cause : undefined,
      });
    } finally {
      await this.removeContainer(containerName);
      await rm(root, { recursive: true, force: true }).catch(() => {
        this.logger.warn('[RuntimeExecutor] Execution cleanup was deferred', { mode: 'docker', category: 'staging_directory' });
      });
    }
  }

  async checkReadiness(): Promise<void> {
    if (this.readiness && this.readiness.expiresAt > Date.now()) return this.readiness.check;
    const check = this.performReadinessCheck();
    this.readiness = { expiresAt: Date.now() + 30_000, check };
    try { await check; } catch (cause) { this.readiness = undefined; throw cause; }
  }

  private async performReadinessCheck(): Promise<void> {
    await this.runDocker(['info', '--format', '{{.ServerVersion}}'], 8_192, 8_192);
    for (const runtimeType of ['node', 'python', 'ubuntu'] as const) {
      await this.runDocker(['image', 'inspect', this.image(runtimeType), '--format', '{{.Id}}'], 8_192, 8_192);
    }
    const root = await mkdtemp(join(tmpdir(), 'gaia-runtime-probe-'));
    try {
      await this.prepareBindMountOwnership([root]);
      const args = [
        'run', '--rm', '--read-only', '--network', 'none', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--mount', `type=bind,source=${root},target=/runtime/output`,
      ];
      const user = this.runtimeUser();
      if (user) args.push('--user', user);
      args.push(this.image('node'), '/usr/bin/env', 'node', '-e', "require('fs').writeFileSync('/mnt/data/probe','ok')");
      await this.runDocker(args, 8_192, 8_192);
      await stat(join(root, 'probe'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  async reconcileStaleExecutions(): Promise<void> {
    const listed = await this.runDocker(['ps', '-aq', '--filter', 'label=gaia.execution.kind=runtime'], 65_536, 8_192);
    const ids = listed.stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    const expired: string[] = [];
    for (const id of ids) {
      const inspected = await this.runDocker([
        'inspect', id, '--format', '{{index .Config.Labels "gaia.execution.expiresAt"}}',
      ], 8_192, 8_192);
      const expiresAt = Date.parse(inspected.stdout.trim());
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) expired.push(id);
    }
    if (expired.length) await this.runDocker(['rm', '-f', ...expired], 65_536, 65_536);
  }

  private async prepareInput(runtimeType: RuntimeType, input: string, directory: string) {
    if (runtimeType === 'python') {
      const inputPath = join(directory, 'notebook.ipynb');
      await writeFile(inputPath, JSON.stringify({
        cells: [{ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: [input] }],
        metadata: {}, nbformat: 4, nbformat_minor: 4,
      }), { mode: 0o600 });
      return {
        inputPath, inputTarget: '/runtime/input/notebook.ipynb',
        command: ['/usr/bin/env', 'jupyter', 'nbconvert', '--to', 'notebook', '--execute',
          '/runtime/input/notebook.ipynb', '--output', 'executed.ipynb', '--output-dir', '/runtime/internal'],
      };
    }
    const extension = runtimeType === 'node' ? 'js' : 'sh';
    const inputPath = join(directory, `script.${extension}`);
    await writeFile(inputPath, input, { mode: 0o600 });
    return {
      inputPath,
      inputTarget: `/runtime/input/script.${extension}`,
      command: runtimeType === 'node'
        ? ['/usr/bin/env', 'node', `/runtime/input/script.${extension}`]
        : ['/usr/bin/env', 'bash', `/runtime/input/script.${extension}`],
    };
  }

  private async runContainer(input: {
    containerName: string; runtimeType: RuntimeType; inputPath: string; inputTarget: string;
    internalDirectory: string; outputDirectory: string; command: string[]; abortSignal?: AbortSignal;
  }): Promise<ProcessResult> {
    const expiry = new Date(Date.now() + this.config.getNumber('runtimeExecutor.timeoutMs') + 300_000).toISOString();
    const args = buildDockerRunArguments({
      containerName: input.containerName,
      expiresAt: expiry,
      networkMode: this.config.getString('runtimeExecutor.docker.networkMode') as 'none',
      memoryMb: this.config.getNumber('runtimeExecutor.docker.memoryMb'),
      cpus: this.config.getNumber('runtimeExecutor.docker.cpus'),
      pidsLimit: this.config.getNumber('runtimeExecutor.docker.pidsLimit'),
      tmpfsMb: this.config.getNumber('runtimeExecutor.docker.tmpfsMb'),
      inputPath: input.inputPath,
      inputTarget: input.inputTarget,
      internalDirectory: input.internalDirectory,
      outputDirectory: input.outputDirectory,
      user: this.runtimeUser(),
      image: this.image(input.runtimeType),
      command: input.command,
    });
    return this.spawnBounded(args, {
      stdoutLimit: this.config.getNumber('runtimeExecutor.maxStdoutBytes'),
      stderrLimit: this.config.getNumber('runtimeExecutor.maxStderrBytes'),
      timeoutMs: this.config.getNumber('runtimeExecutor.timeoutMs'),
      abortSignal: input.abortSignal,
      onTerminate: () => this.removeContainer(input.containerName),
    });
  }

  private image(runtimeType: RuntimeType): string {
    return this.config.getString(`runtimeExecutor.docker.images.${runtimeType}`);
  }

  private runtimeUser(): string | undefined {
    return resolveDockerRuntimeUser(process.getuid?.(), process.getgid?.());
  }

  private async prepareBindMountOwnership(paths: string[]): Promise<void> {
    if (process.getuid?.() !== 0) return;
    await Promise.all(paths.map(path => chown(path, RUNTIME_IMAGE_UID, RUNTIME_IMAGE_GID)));
  }

  private async runDocker(args: string[], stdoutLimit: number, stderrLimit: number): Promise<ProcessResult> {
    const result = await this.spawnBounded(args, { stdoutLimit, stderrLimit, timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new RuntimeExecutionError('runtime_unavailable', 'Docker runtime is unavailable');
    return result;
  }

  private spawnBounded(args: string[], options: {
    stdoutLimit: number; stderrLimit: number; timeoutMs: number; abortSignal?: AbortSignal;
    onTerminate?: () => Promise<void>;
  }): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.dockerExecutable(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let termination: RuntimeExecutionError | undefined;
      const terminate = (error: RuntimeExecutionError) => {
        if (termination) return;
        termination = error;
        child.kill('SIGKILL');
        void options.onTerminate?.();
      };
      child.stdout.on('data', chunk => {
        const buffer = Buffer.from(chunk);
        stdoutBytes += buffer.length;
        if (stdoutBytes > options.stdoutLimit) terminate(new RuntimeExecutionError('runtime_resource_limit', 'Runtime stdout exceeded its limit'));
        else stdout.push(buffer);
      });
      child.stderr.on('data', chunk => {
        const buffer = Buffer.from(chunk);
        stderrBytes += buffer.length;
        if (stderrBytes > options.stderrLimit) terminate(new RuntimeExecutionError('runtime_resource_limit', 'Runtime stderr exceeded its limit'));
        else stderr.push(buffer);
      });
      const timer = setTimeout(() => terminate(new RuntimeExecutionError('runtime_timeout', 'Runtime execution timed out')), options.timeoutMs);
      timer.unref?.();
      const abort = () => terminate(new RuntimeExecutionError('runtime_cancelled', 'Runtime execution was cancelled'));
      options.abortSignal?.addEventListener('abort', abort, { once: true });
      if (options.abortSignal?.aborted) abort();
      child.on('error', cause => { clearTimeout(timer); reject(new RuntimeExecutionError('runtime_unavailable', 'Runtime backend is unavailable', { cause })); });
      child.on('close', code => {
        clearTimeout(timer);
        options.abortSignal?.removeEventListener('abort', abort);
        if (termination) return reject(termination);
        resolve({ exitCode: code ?? 1, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
      });
    });
  }

  private async removeContainer(containerName: string): Promise<void> {
    await new Promise<void>(resolve => {
      let executable: string;
      try { executable = this.dockerExecutable(); } catch { return resolve(); }
      const child = spawn(executable, ['rm', '-f', containerName], { windowsHide: true, stdio: 'ignore' });
      child.once('close', () => resolve());
      child.once('error', () => resolve());
    });
  }

  private dockerExecutable(): string {
    this.dockerExecutablePath ??= resolveDockerExecutable();
    return this.dockerExecutablePath;
  }
}
