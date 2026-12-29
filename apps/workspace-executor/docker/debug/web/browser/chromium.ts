// A pipe confines the debugger connection to the adapter and this browser.
// No DevTools TCP listener is available to a guest application.
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import type { Arguments, BrowserEvent, Command, Result } from './protocol.js';

type ProtocolReply = { id: number; result: unknown; error?: { message: string } };

export async function chromium(receive: (packet: BrowserEvent) => void, closed: () => void) {
  const child = spawn(
    '/opt/chrome',
    [
      '--headless',
      '--lang=en-US',
      '--disable-gpu',
      '--disable-extensions',
      '--num-raster-threads=2',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--disable-background-networking',
      '--user-data-dir=/tmp/gaia',
      '--remote-debugging-pipe',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );

  const input = child.stdio[3];
  const output = child.stdio[4];
  if (!(input instanceof Writable) || !(output instanceof Readable)) {
    child.kill();
    throw new Error('Chromium pipe unavailable');
  }
  const send = input.write.bind(input);
  let next = 0;
  let buffer = '';
  let sessionId: string | undefined;
  const pending = new Map<number, (reply: ProtocolReply) => void>();

  function remote<M extends Command>(method: M, params?: Arguments<M>, timeoutMs = 10000) {
    return new Promise<Result<M>>((resolve, reject) => {
      const id = ++next;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Browser command timed out'));
      }, timeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timeout);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result as Result<M>);
      });
      send(JSON.stringify({ id, method, params: params ?? {}, sessionId }) + '\0');
    });
  }

  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    buffer += chunk;
    if (buffer.length > 16777216) return child.kill();
    for (;;) {
      const i = buffer.indexOf('\0');
      if (i < 0) break;
      const packet: ProtocolReply | BrowserEvent = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      if ('id' in packet) {
        pending.get(packet.id)?.(packet);
        pending.delete(packet.id);
      } else if (sessionId && packet.sessionId === sessionId) {
        receive(packet);
      }
    }
  });
  input.on('error', closed);
  child.once('error', closed);
  child.once('exit', closed);

  // Cold starts under memory pressure can take longer than individual gestures.
  // Use the fresh profile's startup tab. Keeping an unused tab alongside
  // the preview costs another renderer and its thread pool.
  const { targetInfos } = await remote('Target.getTargets', {}, 30000);
  const blank = targetInfos.find((t) => t.type === 'page' && t.url === 'about:blank');
  const { targetId } = blank ?? (await remote('Target.createTarget', { url: 'about:blank' }, 30000));
  ({ sessionId } = await remote('Target.attachToTarget', { targetId, flatten: true }));
  // Check protection before loading any project content. Never fall back to
  // a weaker launch when a host lacks user namespace support.
  await remote('Page.navigate', { url: 'chrome://sandbox/' });
  const deadline = Date.now() + 7500;
  while (Date.now() < deadline) {
    const status =
      (
        await remote('Runtime.evaluate', {
          expression: 'document.body?.innerText',
          returnByValue: true,
        }).catch(() => undefined)
      )?.result?.value ?? '';
    if (
      ['PID namespaces', 'Network namespaces', 'Seccomp-BPF sandbox'].every((key) =>
        status.includes(key + '\tYes'),
      )
    ) {
      await remote('Page.navigate', { url: 'about:blank' });
      return { child, remote };
    }
    await wait(50);
  }
  throw new Error('Chromium sandbox unavailable');
}
