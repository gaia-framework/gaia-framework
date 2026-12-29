import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
import {
  DebugSession,
  adapters,
  interactiveIdleSeconds,
  startInteractiveGuest,
} from '@gaia-framework/action-executor-core/debug';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { requireCode, field, type Task } from '../../domain/Session.js';
import { command, runtimeEnv, type Repository } from './Repository.js';

function validateLine(line: string) {
  for (const character of line) {
    const code = character.codePointAt(0) ?? 0;
    requireCode(code >= 32 && code !== 127);
  }
}

interface Lease {
  id: string;
  key: string;
  revision: string;
  name: string;
  repo: Repository;
  sequence: number;
  output: string;
  dap: boolean;
  debugOnly: boolean;
  debug: DebugSession;
  offset: number;
  process?: ChildProcessWithoutNullStreams;
  stopGuest?: () => void;
  timer?: NodeJS.Timeout;
}

// A terminal is an isolated, disposable snapshot, never a writer on the reviewed checkout.
export class Terminals {
  private readonly leases = new Map<string, Lease>();

  constructor(private readonly signal?: AbortSignal) {
    signal?.addEventListener(
      'abort',
      () => {
        for (const [id, lease] of this.leases) void this.close(id, lease);
      },
      { once: true },
    );
  }

  async disconnect(key: string) {
    await Promise.all(
      Array.from(this.leases, ([id, lease]) =>
        lease.key === key ? this.close(id, lease) : Promise.resolve(),
      ),
    );
  }

  async close(id: string, lease: Lease) {
    if (this.leases.get(id) !== lease) return;
    this.leases.delete(id);
    clearTimeout(lease.timer);
    lease.debug?.close();
    if (lease.debugOnly) return;
    lease.process?.kill();
    lease.stopGuest?.();
    await command('docker', ['rm', '-f', lease.name], lease.repo.root).catch(() => {});
  }

  async request(row: Task, key: string, repo: Repository, image: string, input: Record<string, unknown>) {
    this.signal?.throwIfAborted();
    let lease = this.leases.get(row.id);
    if (input.op === 'open' && !lease) {
      lease = this.openTerminal(row, key, repo, input);
      // A debugger-only session starts its own guest and needs no writable shell.
      if (lease.debugOnly) return this.snapshot(lease, input);
      await this.startTerminal(row, repo, image, lease);
    }
    requireCode(
      lease?.key === key && (lease.debugOnly || lease.process),
      'No active terminal for this connection',
      409,
    );
    if (input.op !== 'open') requireCode(lease.id === input.id, 'Terminal changed', 409);
    if (input.op === 'close') {
      await this.close(row.id, lease);
      return { closed: true };
    }
    requireCode(['open', 'read', 'line', 'interrupt', 'keys', 'resize', 'debug'].includes(field(input.op)));
    requireCode(
      !lease.debugOnly || ['open', 'read', 'debug'].includes(field(input.op)),
      'End the preview session before opening a shell.',
      409,
    );
    if (input.op === 'debug') {
      await this.requestDebug(row, repo, lease, input);
    }
    if (lease.debugOnly) return this.snapshot(lease, input);
    await this.sendInput(repo, lease, input);
    requireCode(this.leases.get(row.id) === lease, 'Terminal disconnected', 409);
    return this.snapshot(lease, input);
  }

  private async sendInput(repo: Repository, lease: Lease, input: Record<string, unknown>) {
    requireCode(lease.process, 'Shell disconnected', 409);
    if (input.op === 'resize') {
      const cols = Number(input.cols),
        rows = Number(input.rows);
      requireCode(
        Number.isInteger(cols) &&
          Number.isInteger(rows) &&
          cols >= 2 &&
          cols <= 500 &&
          rows >= 1 &&
          rows <= 250,
      );
      await command(
        'docker',
        ['exec', lease.name, 'stty', '-F', '/dev/pts/0', 'cols', String(cols), 'rows', String(rows)],
        repo.root,
      );
    }
    if (input.op === 'keys') {
      requireCode(input.sequence === lease.sequence, 'Input already submitted', 409);
      const keys = input.keys;
      requireCode(typeof keys === 'string' && keys.length > 0 && keys.length <= 2048);
      requireCode(
        lease.process.stdin.writable && lease.process.stdin.writableLength < 8192,
        'Terminal busy',
        409,
      );
      lease.sequence++;
      lease.process.stdin.write(keys);
    }
    if (input.op === 'line' || input.op === 'interrupt') {
      requireCode(lease.sequence === input.sequence, 'Input already submitted. Refresh terminal.', 409);
      const line = input.op === 'line' ? field(input.line, 2048) : '';
      validateLine(line);
      requireCode(
        lease.process.stdin.writable && lease.process.stdin.writableLength < 8192,
        'Terminal busy',
        409,
      );
      lease.sequence++;
      lease.process.stdin.write(input.op === 'line' ? line + '\n' : '\x03');
    }
  }

  private async requestDebug(row: Task, repo: Repository, lease: Lease, input: Record<string, unknown>) {
    requireCode(
      lease.dap && lease.sequence === input.sequence,
      'Debugger unavailable or stale request',
      409,
    );
    lease.sequence++;
    await lease.debug.request(
      {
        root: repo.root,
        serviceScope: { sessionId: row.id, owner: row.owner },
        revision: lease.revision,
        files: () => repo.entries(),
        tree: () => repo.tree(),
        gitEnv: runtimeEnv('git'),
        dockerEnv: runtimeEnv('docker'),
      },
      input,
    );
    requireCode(this.leases.get(row.id) === lease, 'Terminal disconnected', 409);
  }

  private openTerminal(row: Task, key: string, repo: Repository, input: Record<string, unknown>) {
    requireCode(
      row.state === 'review' && row.review && input.version === row.version,
      'Refresh before opening the terminal',
      409,
    );
    requireCode(this.leases.size < 4, 'Terminal capacity reached', 429);
    const debugOnly = input.debugOnly === true;
    const dap = adapters().length > 0;
    requireCode(!debugOnly || dap, 'This host has no debugger images configured.', 422);
    const active: Lease = {
      debug: new DebugSession({ interactive: true }),
      dap,
      debugOnly,
      id: randomUUID(),
      key,
      revision: row.review.revision,
      repo,
      name: 'gaia-shell-' + randomUUID(),
      output: '',
      offset: 0,
      sequence: 0,
    };
    this.leases.set(row.id, active);
    const close = () => void this.close(row.id, active);
    active.timer = setTimeout(close, interactiveIdleSeconds * 1000);
    active.timer.unref();
    return active;
  }

  private async startTerminal(row: Task, repo: Repository, image: string, active: Lease) {
    const close = () => void this.close(row.id, active);
    try {
      const files = await repo.entries();
      requireCode((await repo.tree()) === active.revision, 'Checkout changed', 409);
      this.signal?.throwIfAborted();
      requireCode(this.leases.get(row.id) === active, 'Terminal disconnected', 409);
      active.stopGuest = await startInteractiveGuest(repo.sandbox(active.name), image, this.signal, close);
      if (this.signal?.aborted || this.leases.get(row.id) !== active) {
        // A fence during docker run can beat container creation.
        active.stopGuest();
        await command('docker', ['rm', '-f', active.name], repo.root).catch(() => {});
        this.signal?.throwIfAborted();
        requireCode(false, 'Terminal disconnected', 409);
      }
      await repo.transfer(files, ['exec', '-i', active.name, 'node']);
      this.signal?.throwIfAborted();
      requireCode(this.leases.get(row.id) === active, 'Terminal disconnected', 409);
      const child = spawn(
        hostExecutable('docker', repo.root),
        [
          'exec',
          '-i',
          '-e',
          'HOME=/tmp',
          '-e',
          'TERM=xterm-256color',
          active.name,
          'script',
          '-qefc',
          '/bin/sh -i',
          '/dev/null',
        ],
        { windowsHide: true, cwd: repo.root, env: runtimeEnv('docker') },
      );
      active.process = child;
      const append = (chunk: string) => {
        active.offset += chunk.length;
        active.output = (active.output + chunk).slice(-32000);
      };
      child.stdout.setEncoding('utf8').on('data', append);
      child.stderr.setEncoding('utf8').on('data', append);
      child.stdin.on('error', close);
      child.on('error', close);
      child.on('exit', close);
    } catch (e) {
      await this.close(row.id, active);
      throw e;
    }
  }

  private snapshot(lease: Lease, input: Record<string, unknown>) {
    lease.timer?.refresh();
    return {
      idleTimeoutSeconds: interactiveIdleSeconds,
      ...(lease.debugOnly ? { debugOnly: true } : {}),
      dap: lease.dap,
      adapters: adapters(),
      debug: lease.debug?.snapshot,
      id: lease.id,
      revision: lease.revision,
      sequence: lease.sequence,
      ...(input.vt === true
        ? {
            offset: lease.offset,
            data: lease.output.slice(
              Math.max(0, (Number(input.offset) || 0) - lease.offset + lease.output.length),
            ),
          }
        : {}),
      output: input.vt === true ? '' : stripVTControlCharacters(lease.output).replaceAll('\r', ''),
    };
  }
}
