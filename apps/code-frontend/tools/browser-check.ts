// Print a config entry. No repository file is read or executed on the host.
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';

interface Viewport {
  width: number;
  height: number;
  device: string;
  path: string;
}

interface ChromeReplies {
  'Target.getTargets': { targetInfos: { type: string; url: string; targetId: string }[] };
  'Target.createTarget': { targetId: string };
  'Target.attachToTarget': { sessionId: string };
  'Emulation.setDeviceMetricsOverride': unknown;
  'Page.navigate': unknown;
  'Runtime.evaluate': { result: { value: { url: string; ready: string; width: number; content: number; missingAlt: number } } };
  'Page.captureScreenshot': { data: string };
}

type ResponseMessage = { result: unknown; error?: { message: string } };

// This function is serialized into the bounded command sent to the guest.
// Keep dependencies inside the function and pass configuration explicitly.
async function probe({ width, height, device, path }: Viewport) {
  const { spawn } = await import('node:child_process');
  const { readdirSync } = await import('node:fs');
  const root = '/ms-playwright/';
  const dir = readdirSync(root).find((name) => /^chromium-\d+$/.test(name));
  const child = spawn(
    root + dir + '/chrome-linux64/chrome',
    [
      '--headless',
      '--num-raster-threads=1',
      '--disable-software-rasterizer',
      '--disable-extensions',
      '--disable-crash-reporter',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-first-run',
      '--disable-background-networking',
      '--user-data-dir=/tmp/probe',
      '--remote-debugging-pipe',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );

  let seq = 0;
  let buffer = '';
  const delimiter = String.fromCodePoint(0);
  const pending = new Map<number, (message: ResponseMessage) => void>();

  (child.stdio[4] as Readable).setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf(delimiter)) >= 0) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });

  function send<M extends keyof ChromeReplies>(method: M, params?: object, sessionId?: string) {
    return new Promise<ChromeReplies[M]>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result as ChromeReplies[M])));
      (child.stdio[3] as Writable).write(JSON.stringify({ id, sessionId, method, params }) + delimiter);
    });
  }

  child.on('exit', () => {
    if (pending.size) process.exit(2);
  });
  const timer = setTimeout(() => {
    child.kill();
    process.exit(2);
  }, 16000);

  try {
    const { targetInfos } = await send('Target.getTargets');
    const blank = targetInfos.find((target) => target.type === 'page' && target.url === 'about:blank');
    const { targetId } = blank ?? (await send('Target.createTarget', { url: 'about:blank' }));
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const run = <M extends keyof ChromeReplies>(method: M, params: object) => send(method, params, sessionId);
    const url = 'file:///work/' + path;
    await run('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      mobile: device !== 'desktop',
      deviceScaleFactor: 1,
    });
    await run('Page.navigate', { url });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const { result } = await run('Runtime.evaluate', {
      expression: `({
        url: location.href,
        ready: document.readyState,
        title: document.title.slice(0, 128),
        width: innerWidth,
        content: document.documentElement.scrollWidth,
        missingAlt: document.querySelectorAll("img:not([alt])").length
      })`,
      returnByValue: true,
    });
    const page = result.value;
    if (page.url !== url || page.ready !== 'complete') throw new Error('Page unavailable');

    const shot = await run('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 55,
      clip: { x: 0, y: 0, width, height, scale: 0.22 },
    });
    const jpeg = shot.data.length < 14000 ? shot.data : undefined;
    console.log(JSON.stringify({ viewport: device, requestedWidth: width, ...page, jpeg }));
    // Mobile emulation can scale a desktop layout to fit. A page with no
    // viewport declaration may report 980px and appear to have no overflow.
    process.exitCode = page.width !== width || page.content > page.width || page.missingAlt ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Browser check failed');
    process.exitCode = 2;
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

export function browserCheck(targetId: string, image: string, path: string, device: string) {
  const widths: Record<string, [number, number]> = { phone: [390, 844], tablet: [820, 1180], desktop: [1440, 900] };
  if (
    !/^[\w-]+$/.test(targetId) ||
    !/^[a-z0-9][a-z0-9/_:.-]*@sha256:[a-f0-9]{64}$/.test(image) ||
    !/^[\w./-]+\.html?$/.test(path) ||
    path.startsWith('/') ||
    path.split('/').some((s) => !s || s === '..') ||
    !Object.hasOwn(widths, device)
  )
    throw new Error('Expected target, pinned image, relative HTML file and viewport');
  const [width, height] = widths[device];
  const settings = JSON.stringify({ width, height, device, path });
  const script = `(${probe.toString().replace(/^ +/gm, '')})(${settings})`;
  const command = "node -e '" + script.replaceAll("'", String.raw`'\''`) + "'";
  if (command.length > 4000) throw new Error('Probe exceeds command budget');
  return {
    id: 'browser-' + targetId + '-' + device,
    targetId,
    name: 'Check ' + path + ' · ' + device + ' (' + width + ' px)',
    image,
    sandbox: 'chromium',
    command,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, image, file, device] = process.argv.slice(2);
  console.log(JSON.stringify(browserCheck(target, image, file, device), null, 2));
}
