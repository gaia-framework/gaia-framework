import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, open, rm } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface OneTimeSecretSink {
  write(secret: string): Promise<void>;
  abort(): Promise<void>;
}

export async function createOneTimeSecretSink(secretFile?: string): Promise<OneTimeSecretSink> {
  if (secretFile) {
    const handle = await open(secretFile, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      await restrictSecretFileAccess(secretFile);
    } catch {
      await handle.close().catch(() => undefined);
      await rm(secretFile, { force: true }).catch(() => undefined);
      throw new Error('Unable to secure the requested secret file.');
    }
    let settled = false;
    return {
      async write(secret: string) {
        if (settled) throw new Error('The protected secret destination is already closed.');
        try {
          await handle.writeFile(`${secret}\n`, 'utf8');
          await handle.close();
          settled = true;
        } catch {
          settled = true;
          await handle.close().catch(() => undefined);
          await rm(secretFile, { force: true }).catch(() => undefined);
          throw new Error('Unable to write the one-time secret to the protected file.');
        }
        process.stderr.write('The one-time secret was written to the requested protected file.\n');
      },
      async abort() {
        if (settled) return;
        settled = true;
        await handle.close().catch(() => undefined);
        await rm(secretFile, { force: true }).catch(() => undefined);
      },
    };
  }
  if (!process.stdout.isTTY) {
    throw new Error('Refusing to create a credential when output is redirected. Use --secret-file.');
  }
  let settled = false;
  return {
    async write(secret: string) {
      if (settled) throw new Error('The one-time secret destination is already closed.');
      settled = true;
      process.stdout.write('\nOne-time secret (it will not be shown again):\n');
      process.stdout.write(`${secret}\n\n`);
    },
    async abort() {
      settled = true;
    },
  };
}

export async function writeOneTimeSecret(secret: string, secretFile?: string): Promise<void> {
  const sink = await createOneTimeSecretSink(secretFile);
  await sink.write(secret);
}

async function restrictSecretFileAccess(path: string): Promise<void> {
  if (process.platform !== 'win32') {
    await chmod(path, 0o600);
    return;
  }

  const { stdout } = await execFileAsync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    windowsHide: true,
  });
  const currentUserSid = stdout.match(/"[^"]+","(S-[^"]+)"/)?.[1];
  if (!currentUserSid) throw new Error('Unable to resolve the current Windows user.');

  await execFileAsync('icacls.exe', [
    path,
    '/inheritance:r',
    '/grant:r',
    `*${currentUserSid}:(F)`,
    '*S-1-5-18:(F)',
    '*S-1-5-32-544:(F)',
  ], { windowsHide: true });
}
