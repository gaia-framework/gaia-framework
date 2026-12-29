import { randomBytes } from 'node:crypto';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { startFixture } from './fixture.ts';

async function run() {
  const [extensionId, ...extra] = process.argv.slice(2);
  if (!/^[a-p]{32}$/.test(extensionId) || extra.length) {
    throw new Error('Use node demo.mjs <32-letter extension ID> in a disposable OS account.');
  }
  // Match the launcher's path restrictions before printing shell commands.
  if (/[\r\n"%!`$]/.test(tmpdir())) {
    throw new Error('Choose a temporary directory with a plain local path.');
  }
  const directory = await mkdtemp(join(tmpdir(), 'gaia-chrome-demo-'));
  const keyFile = join(directory, 'demo.key');
  const file = join(directory, 'bridge.json');
  const lifetime = new AbortController();
  let timer;
  try {
    const exclusive = { mode: 0o600, flag: 'wx' };
    await writeFile(keyFile, randomBytes(32), exclusive);
    const { config, origin, read } = await startFixture(keyFile, lifetime.signal);
    await writeFile(
      file,
      JSON.stringify({ ...config, extensionId, chatExtensionId: extensionId }),
      exclusive,
    );
    console.log('Use only a disposable OS account and a clean, signed-out Chrome profile.');
    console.log('In a second terminal in this demo folder, check then register the test host.');
    console.log('node native/register.mjs "' + file + '" --check');
    console.log('node native/register.mjs "' + file + '"');
    console.log('Open only this sample page in the test profile', origin + '/');
    console.log('Enable Toolbar sharing or Connect from chat in Chrome access. See README.md.');
    console.log('Enter toolbar or chat for one read. Enter exit to stop. Session expires in 30 minutes.');

    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const stop = () => terminal.close();
    timer = setTimeout(stop, 30 * 60 * 1000);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    terminal.once('SIGINT', stop);
    let busy = false;
    terminal.on('line', (line) => {
      const mode = line.trim();
      if (mode === 'exit') return stop();
      if (mode !== 'toolbar' && mode !== 'chat') return console.log('Choose toolbar, chat or exit.');
      if (busy) return console.log('Finish the current request first.');
      busy = true;
      read(mode)
        .catch((error) => console.error('Read failed.', error.message))
        .finally(() => {
          busy = false;
        });
    });
    await new Promise((resolve) => terminal.once('close', resolve));
  } finally {
    clearTimeout(timer);
    // readline.close() leaves a piped stdin handle open on Windows.
    process.stdin.destroy();
    lifetime.abort();
    for (const path of [keyFile, file]) {
      await unlink(path).catch((error) => {
        if (error.code !== 'ENOENT') console.error('Remove the temporary file manually.', path);
      });
    }
    await rmdir(directory).catch(() => console.error('Check the temporary folder.', directory));
    console.log('Demo stopped. Remove the extension and test registration as described in README.md.');
  }
}

await run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
