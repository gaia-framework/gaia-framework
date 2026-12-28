import { execFileSync } from 'node:child_process';
import { readFile, mkdir, writeFile, stat, rename, lstat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const name = 'org.gaiaframework.code.tab';
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';

async function install() {
  if (!windows && !mac) throw new Error('Use a Windows or macOS desktop.');
  if (!process.argv[2]) throw new Error('Specify a local bridge configuration file.');
  const file = resolve(process.argv[2]);
  const configFile = JSON.parse(await readFile(file, 'utf8'));
  const { extensionId, keyFile, endpoint, host, origins } = configFile;
  const { chatExtensionId } = configFile;
  const url = new URL(endpoint);
  const valid = (value) => {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1');
  };
  if (
    !/^[a-p]{32}$/.test(extensionId) ||
    (configFile.allowTaskRequests === true && !/^[a-p]{32}$/.test(chatExtensionId)) ||
    !/^[a-z0-9_-]{1,64}$/i.test(host) ||
    !valid(endpoint) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith('/code/browser-bridge') ||
    !Array.isArray(origins) ||
    (!origins.length && configFile.allowSelectedHttps !== true) ||
    origins.some((value) => !valid(value) || new URL(value).origin !== value)
  ) {
    throw new Error('Check the extension ID, host, allowed origins and bridge URL.');
  }

  const key = await stat(keyFile);
  if (!isAbsolute(keyFile) || !key.isFile() || key.size !== 32 || (mac && key.mode & 0o077)) {
    throw new Error('Provide the absolute path to a private 32-byte key.');
  }
  const dir = windows
    ? join(process.env.LOCALAPPDATA, 'GAIA', 'Code', 'Tab')
    : join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');
  const launcher = join(dir, name + (windows ? '.cmd' : '.sh'));
  const manifest = join(dir, name + '.json');
  const binary = fileURLToPath(new URL('host.mjs', import.meta.url));
  const parts = [process.execPath, binary, file];
  if (parts.some((value) => /[\r\n"%!`$]/.test(value)))
    throw new Error('Unsupported launcher path character.');
  const command = parts.map((value) => '"' + value + '"').join(' ');
  const script = windows ? '@echo off\r\n@' + command + ' %*\r\n' : '#!/bin/sh\nexec ' + command + ' "$@"\n';
  const config = {
    name,
    description: 'GAIA Code shared tab',
    path: launcher,
    type: 'stdio',
    allowed_origins: [
      ...new Set([
        'chrome-extension://' + extensionId + '/',
        ...(configFile.allowTaskRequests === true ? ['chrome-extension://' + chatExtensionId + '/'] : []),
      ]),
    ],
  };

  if (process.argv[3] === '--check') {
    console.log('Bridge configuration checked. No changes made.');
    return;
  }
  const location = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + name;
  const registry = windows ? join(process.env.SystemRoot, 'System32', 'reg.exe') : undefined;
  if (windows) {
    let current;
    try {
      current = execFileSync(registry, ['query', location, '/ve'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (error) {
      if (error.status !== 1) throw error;
    }
    if (current && !current.trimEnd().endsWith(manifest)) throw new Error('A different host is registered.');
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // Update only an installation pointing at this exact executable, checkout
  // and configuration file. Do not substitute a different native launcher.
  if (process.argv[3] === '--update') {
    const prior = JSON.parse(await readFile(manifest, 'utf8'));
    if (
      !(await lstat(launcher)).isFile() ||
      !(await lstat(manifest)).isFile() ||
      (await readFile(launcher, 'utf8')) !== script ||
      prior.name !== name ||
      prior.path !== launcher ||
      prior.type !== 'stdio' ||
      !prior.allowed_origins?.includes(config.allowed_origins[0])
    ) {
      throw new Error('The existing registration belongs to a different installation.');
    }
    const temporary = manifest + '.' + process.pid + '.tmp';
    await writeFile(temporary, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
    try {
      await rename(temporary, manifest);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    console.log('Updated allowed extensions for the current installation.');
    return;
  }

  await writeFile(launcher, script, { mode: 0o700, flag: 'wx' });
  await writeFile(manifest, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
  if (windows) execFileSync(registry, ['add', location, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f']);
  console.log('Registered the current user’s GAIA Code tab bridge.');
}

install().catch((error) => {
  console.error('Registration failed.', error.code || error.message);
  process.exitCode = 1;
});
