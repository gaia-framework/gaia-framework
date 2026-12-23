import { connect, type Socket } from 'node:net';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import { ActionFrameDecoder, ActionFrameTooLargeError, actionDigest, directory, encodeFrame, parseWorkloadFrame, type ActionBinding, type ExecuteFrame } from '../protocol/ActionFrames.js';
import type { WorkspaceActionTransport } from '../../runtime/WorkspaceActionTransport.js';
import { boundShellResult, shellOutputLimit } from '../protocol/ShellOutputLimit.js';

/** Only declared action data crosses this socket. No environment serialization or retry. */
export class WorkloadActionClient implements WorkspaceActionTransport {
  private readonly sockets = new Set<Socket>();

  constructor(private readonly socketPath: string, private readonly binding: ActionBinding,
    private readonly maximumOutputBytes = shellOutputLimit(), private readonly localDocker = false) { }

  close(): void { for (const socket of this.sockets) socket.destroy(); }

  async handleMessage(request: ActionRequest, context: { env: ActionEnvironment; sendResp: (response: ActionResponse) => void },
    beforePrivateCloneDelivery?: () => Promise<() => void>): Promise<void> {
    if (context.env.abortSignal?.aborted) throw new Error('Isolated action was cancelled before dispatch');
    const socketInfo = await lstat(this.socketPath);
    if (!socketInfo.isSocket() || await realpath(this.socketPath) !== this.socketPath) throw new Error('Isolated workload socket is unavailable');
    const workingDirectory = path.relative(context.env.rootDir, context.env.workingDirectory ?? context.env.currentDir ?? context.env.rootDir).split(path.sep).join('/') || '.';
    if (!directory(workingDirectory)) throw new Error('Isolated working directory is invalid');
    const contents: Omit<ExecuteFrame, 'digest'> = {
      version: 1, kind: 'execute', binding: this.binding,
      request, workingDirectory, unlimitedCommand: context.env.shell?.timeoutMs === null
    };
    let frame: Buffer;
    try { frame = encodeFrame({ ...contents, digest: actionDigest(contents) }); }
    catch (error) {
      if (!this.localDocker || !(error instanceof ActionFrameTooLargeError) || beforePrivateCloneDelivery) throw error;
      context.sendResp({ id: request.id, action: request.action, success: false,
        error: 'Workspace request exceeds the 16 MiB action limit' });
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const socket = connect(this.socketPath), decoder = new ActionFrameDecoder();
      this.sockets.add(socket);
      const received = { stdout: 0, stderr: 0 };
      let finished = false, connected = false;
      const timer = setTimeout(() => socket.destroy(new Error('Isolated workload connection timed out')), 5000);
      const fail = () => {
        if (!finished) {
          finished = true;
          reject(new Error('Isolated action outcome is unknown'));
        }
      };
      const cancel = () => { if (connected && !finished) socket.write(encodeFrame({ version: 1, kind: 'cancel', id: request.id })); };
      socket.once('connect', () => {
        clearTimeout(timer);
        connected = true;
        const write = (assertAuthority?: () => void) => {
          if (finished || socket.destroyed || context.env.abortSignal?.aborted) {
            socket.destroy();
            fail();
            return;
          }
          assertAuthority?.();
          socket.write(frame);
        };
        if (!beforePrivateCloneDelivery) {
          write();
          return;
        }
        void beforePrivateCloneDelivery().then(write).catch(() => {
          socket.destroy();
          fail();
        });
      });
      context.env.abortSignal?.addEventListener('abort', cancel, { once: true });
      socket.on('error', fail);
      socket.once('close', () => {
        this.sockets.delete(socket);
        clearTimeout(timer);
        context.env.abortSignal?.removeEventListener('abort', cancel);
        fail();
      });
      socket.on('data', bytes => {
        try {
          decoder.push(bytes, value => {
            if (finished) throw new Error('Unexpected action data');
            const message = parseWorkloadFrame(value);
            if (message.kind === 'output') {
              if (message.id !== request.id) throw new Error('Output identity mismatch');
              const chunk = Buffer.from(message.bytes, 'base64');
              if (!chunk.length || chunk.length > this.maximumOutputBytes - received[message.stream]) {
                throw new Error('Isolated shell output exceeds its bound');
              }
              received[message.stream] += chunk.length;
              context.env.onShellOutput?.(message.stream, chunk);
              return;
            }
            if (message.response.id !== request.id || message.response.action !== request.action) throw new Error('Response identity mismatch');
            if (request.action === 'exec') boundShellResult(message.response.payload, this.maximumOutputBytes);
            if (request.action === 'cd' && message.response.success) {
              context.env.currentDir = path.resolve(context.env.rootDir, message.workingDirectory);
              context.env.workingDirectory = context.env.currentDir;
            }
            context.sendResp(message.response);
            finished = true;
            socket.end();
            resolve();
          });
        } catch {
          socket.destroy();
          fail();
        }
      });
    });
  }
}
