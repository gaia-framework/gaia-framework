import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

export class CodeError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function requireCode(ok: unknown, message = 'Invalid request', status = 400): asserts ok {
  if (!ok) throw new CodeError(status, message);
}

export function field(value: unknown, max = 4000) {
  requireCode(typeof value === 'string' && value.trim() && value.length <= max);
  return value;
}

export function allowedPath(path: string) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length < 512 &&
    !/[\\:]/.test(path) &&
    !Array.from(path).some((c) => c.charCodeAt(0) < 32) &&
    path
      .split('/')
      .every(
        (part) =>
          !!part &&
          !/^(?:\.{1,2}|\.git|\.env(?:\..*)?|\.ssh|\.npmrc|\.netrc|id_rsa|.*\.(?:key|pem|pfx|p12))$/i.test(
            part,
          ),
      )
  );
}

export function runtimeEnv() {
  const { PATH, SystemRoot, TEMP, TMP, HOME, USERPROFILE, APPDATA, LOCALAPPDATA } = process.env;
  return { PATH, SystemRoot, TEMP, TMP, HOME, USERPROFILE, APPDATA, LOCALAPPDATA };
}

export async function docker(args: string[], signal?: AbortSignal) {
  const result = await promisify(execFile)('docker', args, {
    signal,
    windowsHide: true,
    timeout: 42000,
    maxBuffer: 1024 * 1024,
    env: runtimeEnv(),
  });
  return result.stdout;
}
