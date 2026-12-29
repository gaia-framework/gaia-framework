import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { hostExecutable } from '../runtime/HostExecutable.js';

const browserErrors = {
  browser_disconnected: 'The browser closed. Reopen the app to continue.',
  browser_input_unconfirmed:
    'Could not confirm the browser action. Refresh the view and check the page before trying again.',
  browser_capture_unavailable: 'The browser view is unavailable. Refresh the view before continuing.',
} as const;

export class CodeError extends Error {
  constructor(
    public status: number,
    message: string,
    public readonly reason?: keyof typeof browserErrors,
  ) {
    super(message);
  }
}

export function browserFailure(reason: keyof typeof browserErrors) {
  return new CodeError(503, browserErrors[reason], reason);
}

// Keep remote diagnostics to a known category. A Local Agent never supplies
// arbitrary error text, page data or an HTTP status to a paired client.
export function remoteBrowserFailure(reason: unknown) {
  if (typeof reason === 'string' && Object.hasOwn(browserErrors, reason)) {
    return browserFailure(reason as keyof typeof browserErrors);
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
    !Array.from(path).some((c) => c.codePointAt(0)! < 32) &&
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
  const result = await promisify(execFile)(hostExecutable('docker'), args, {
    signal,
    windowsHide: true,
    timeout: 42000,
    maxBuffer: 1024 * 1024,
    env: runtimeEnv(),
  });
  return result.stdout;
}
