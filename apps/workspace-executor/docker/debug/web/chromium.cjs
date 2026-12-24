// A pipe confines the debugger connection to the adapter and this browser.
// No DevTools TCP listener is available to a guest application.
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

async function chromium(receive, closed) {
  const child = spawn(
    '/opt/chrome',
    [
      '--headless',
      '--lang=en-US',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--disable-background-networking',
      '--user-data-dir=/tmp/gaia',
      '--remote-debugging-pipe',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );

  let next = 0;
  let buffer = '';
  let sessionId;
  const pending = new Map();
  function remote(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++next;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(Error('Browser command timed out'));
      }, 10000);
      pending.set(id, (message) => {
        clearTimeout(timeout);
        if (message.error) reject(Error(message.error.message));
        else resolve(message.result);
      });
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }

  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', (chunk) => {
    buffer += chunk;
    if (buffer.length > 16777216) return child.kill();
    for (;;) {
      const i = buffer.indexOf('\0');
      if (i < 0) break;
      const packet = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      if (packet.id) {
        pending.get(packet.id)?.(packet);
        pending.delete(packet.id);
      } else if (sessionId && packet.sessionId === sessionId) {
        receive(packet);
      }
    }
  });
  child.stdio[3].on('error', closed);
  child.once('error', closed);
  child.once('exit', closed);

  const { targetId } = await remote('Target.createTarget', { url: 'about:blank' });
  ({ sessionId } = await remote('Target.attachToTarget', { targetId, flatten: true }));
  // Check protection before loading any project content. Never fall back to
  // a weaker launch when a host lacks user namespace support.
  await remote('Page.navigate', { url: 'chrome://sandbox/' });
  for (let i = 0; i < 50; i++) {
    const status =
      (
        await remote('Runtime.evaluate', {
          expression: 'document.body?.innerText',
          returnByValue: true,
        }).catch(() => ({}))
      ).result?.value ?? '';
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
  throw Error('Chromium sandbox unavailable');
}

module.exports = { chromium };
