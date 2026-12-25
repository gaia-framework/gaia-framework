import { DebugSession, adapters } from '@gaia-framework/action-executor-core/debug';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { requireCode, field, type Task } from '../domain/Session.js';
import { command, runtimeEnv, type Repository } from './Repository.js';

interface Lease {
  id: string;
  key: string;
  revision: string;
  name: string;
  repo: Repository;
  sequence: number;
  output: string;
  dap: boolean;
  debug: DebugSession;
  offset: number;
  process?: ChildProcessWithoutNullStreams;
  timer?: NodeJS.Timeout;
}

// A terminal is an isolated, disposable snapshot, never a writer on the reviewed checkout.
export class Terminals {
  private leases = new Map<string, Lease>();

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
    lease.process?.kill();
    await command('docker', ['rm', '-f', lease.name], lease.repo.root).catch(() => {});
  }

  async request(row: Task, key: string, repo: Repository, image: string, input: Record<string, unknown>) {
    this.signal?.throwIfAborted();
    let lease = this.leases.get(row.id);
    if (input.op === 'open' && !lease) {
      requireCode(
        row.state === 'review' && row.review && input.version === row.version,
        'Refresh before opening the terminal',
        409,
      );
      requireCode(this.leases.size < 4, 'Terminal capacity reached', 429);
      lease = {
        debug: new DebugSession(),
        dap: !!adapters().length,
        id: randomUUID(),
        key,
        revision: row.review.revision,
        repo,
        name: 'gaia-shell-' + randomUUID(),
        output: '',
        offset: 0,
        sequence: 0,
      };
      this.leases.set(row.id, lease);
      try {
        const files = await repo.entries();
        requireCode((await repo.tree()) === lease.revision, 'Checkout changed', 409);
        this.signal?.throwIfAborted();
        requireCode(this.leases.get(row.id) === lease, 'Terminal disconnected', 409);
        // The container deadline also applies if the server is killed.
        await command(
          'docker',
          ['run', '--init', '--rm', '-d', ...repo.sandbox(lease.name), '--entrypoint', 'sleep', image, '300'],
          repo.root,
        );
        if (this.signal?.aborted || this.leases.get(row.id) !== lease) {
          // A fence during docker run can beat container creation.
          await command('docker', ['rm', '-f', lease.name], repo.root).catch(() => {});
          this.signal?.throwIfAborted();
          requireCode(false, 'Terminal disconnected', 409);
        }
        await repo.transfer(files, ['exec', '-i', lease.name, 'node']);
        this.signal?.throwIfAborted();
        requireCode(this.leases.get(row.id) === lease, 'Terminal disconnected', 409);
        const child = spawn(
          'docker',
          [
            'exec',
            '-i',
            '-e',
            'HOME=/tmp',
            '-e',
            'TERM=xterm-256color',
            lease.name,
            'script',
            '-qefc',
            '/bin/sh -i',
            '/dev/null',
          ],
          { windowsHide: true, cwd: repo.root, env: runtimeEnv('docker') },
        );
        const active = lease;
        active.process = child;
        const close = () => {
          void this.close(row.id, active);
        };
        const append = (chunk: string) => {
          active.offset += chunk.length;
          active.output = (active.output + chunk).slice(-32000);
        };
        child.stdout.setEncoding('utf8').on('data', append);
        child.stderr.setEncoding('utf8').on('data', append);
        child.stdin.on('error', close);
        child.on('error', close);
        child.on('exit', close);
        active.timer = setTimeout(close, 295000);
        active.timer.unref();
      } catch (e) {
        await this.close(row.id, lease);
        throw e;
      }
    }
    requireCode(lease && lease.key === key && lease.process, 'No active terminal for this connection', 409);
    if (input.op !== 'open') requireCode(lease.id === input.id, 'Terminal changed', 409);
    if (input.op === 'close') {
      await this.close(row.id, lease);
      return { closed: true };
    }
    requireCode(['open', 'read', 'line', 'interrupt', 'keys', 'resize', 'debug'].includes(field(input.op)));
    if (input.op === 'debug') {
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
    }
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
      requireCode(!Array.from(line).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127));
      requireCode(
        lease.process.stdin.writable && lease.process.stdin.writableLength < 8192,
        'Terminal busy',
        409,
      );
      lease.sequence++;
      lease.process.stdin.write(input.op === 'line' ? line + '\n' : '\x03');
    }
    return {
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
      output: input.vt === true ? '' : stripVTControlCharacters(lease.output).replace(/\r/g, ''),
    };
  }
}
