import { createServer, type Server, type Socket } from 'node:net';
import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import { ActionFrameDecoder, directory, encodeFrame, parseCancel, parseExecute, type ActionBinding, type WorkloadFrame } from '../protocol/ActionFrames.js';
import { shellOutputLimit } from '../protocol/ShellOutputLimit.js';

interface ActionHandler { handleMessage(request: ActionRequest, context: { env: ActionEnvironment; sendResp: (response: ActionResponse) => void }): Promise<void> }

/** Untrusted workload boundary. It never imports command journals or runner credentials. */
export class WorkloadActionServer {
  private readonly sockets = new Set<Socket>();
  private readonly controllers = new Map<Socket, AbortController>();
  private readonly active = new Set<Promise<void>>();
  private server?: Server;
  private stopping = false;

  constructor(private readonly socketPath: string, private readonly binding: ActionBinding,
    private readonly rootDir: string, private readonly handler: ActionHandler, private readonly gui = false,
    private readonly maximumOutputBytes = shellOutputLimit()) { }

  async start(): Promise<void> {
    if (this.server) throw new Error('Workload server already started');
    if (process.platform !== 'linux') throw new Error('Isolated workloads require Linux');
    this.stopping = false;
    const server = createServer(socket => this.accept(socket));
    this.server = server;
    // A stale socket is removed only by the owning machine after old-writer fencing.
    server.listen(this.socketPath);
    await once(server, 'listening');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const controller of this.controllers.values()) controller.abort();
    for (const socket of this.sockets) socket.destroy();
    const closed = this.server ? new Promise<void>(resolve => this.server!.close(() => resolve())) : Promise.resolve();
    await Promise.allSettled([closed, ...this.active]);
    this.server = undefined;
  }

  private accept(socket: Socket): void {
    if (this.stopping) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    const decoder = new ActionFrameDecoder();
    let requestId: string | undefined;
    const deadline = setTimeout(() => socket.destroy(), 5000);
    socket.on('error', () => { });
    socket.once('close', () => {
      clearTimeout(deadline);
      this.controllers.get(socket)?.abort();
      this.sockets.delete(socket);
    });
    socket.on('data', bytes => {
      try {
        decoder.push(bytes, value => {
          if (requestId) {
            if (parseCancel(value).id !== requestId) {
              throw new Error('Cancellation identity mismatch');
            }
            this.controllers.get(socket)?.abort();
            return;
          }
          const frame = parseExecute(value);
          if (frame.binding.workspaceId !== this.binding.workspaceId || frame.binding.generation !== this.binding.generation) throw new Error('Stale workload binding');
          requestId = frame.request.id;
          clearTimeout(deadline);
          const controller = new AbortController();
          this.controllers.set(socket, controller);
          const execution = this.execute(socket, frame.request, frame.workingDirectory, frame.unlimitedCommand, controller);
          this.active.add(execution);
          void execution.finally(() => {
            this.active.delete(execution);
            this.controllers.delete(socket);
          }).catch(() => socket.destroy());
        });
      } catch { socket.destroy(); }
    });
  }

  private async execute(socket: Socket, request: ActionRequest, relativeDirectory: string, unlimited: boolean, controller: AbortController): Promise<void> {
    const root = await realpath(this.rootDir), current = await realpath(path.resolve(root, relativeDirectory));
    const relative = path.relative(root, current).split(path.sep).join('/') || '.';
    if (!directory(relative)) throw new Error('Workload directory escapes root');
    if (controller.signal.aborted) {
      this.send(socket, {
        version: 1, kind: 'result', response: {
          id: request.id, action: request.action,
          success: false, error: 'Action cancelled before workload dispatch', payload: { cancelled: true }
        }, workingDirectory: relative
      });
      socket.end();
      return;
    }
    const env: ActionEnvironment = {
      rootDir: root, currentDir: current, workingDirectory: current,
      permissions: { read: true, write: true, shell: true, gui: this.gui }, abortSignal: controller.signal,
      shell: { maximumOutputBytes: this.maximumOutputBytes, ...(unlimited ? { timeoutMs: null } : {}) }
    };
    const totals = { stdout: 0, stderr: 0 };
    env.onShellOutput = (stream, chunk) => {
      const length = Math.min(chunk.byteLength, this.maximumOutputBytes - totals[stream]);
      totals[stream] += length;
      for (let offset = 0; offset < length; offset += 65536) {
        this.send(socket, {
          version: 1, kind: 'output', id: request.id, stream,
          bytes: Buffer.from(chunk.subarray(offset, Math.min(offset + 65536, length))).toString('base64')
        });
      }
    };
    let replied = false;
    await this.handler.handleMessage(request, {
      env, sendResp: response => {
        if (replied || response.id !== request.id || response.action !== request.action) throw new Error('Workload response mismatch');
        const cwd = path.relative(root, env.workingDirectory ?? env.currentDir ?? root).split(path.sep).join('/') || '.';
        if (!directory(cwd)) throw new Error('Workload directory escapes root');
        replied = true;
        this.send(socket, { version: 1, kind: 'result', response, workingDirectory: cwd });
        socket.end();
      }
    });
    if (!replied) throw new Error('Workload returned no action result');
  }

  private send(socket: Socket, frame: WorkloadFrame): void {
    if (socket.destroyed || socket.writableEnded) return;
    if (socket.writableLength > 2 * 1024 * 1024) {
      socket.destroy();
      return;
    }
    socket.write(encodeFrame(frame));
  }
}
