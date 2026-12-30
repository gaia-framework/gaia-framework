import type { Arguments, Command, Remote, Result } from '../browser/protocol.js';

// Model the reply boundary without manufacturing unrelated Chromium fields.
export function remoteFixture(
  respond: (method: Command, params: Record<string, unknown>) => unknown,
): Remote {
  return async <M extends Command>(method: M, params?: Arguments<M>) =>
    respond(method, { ...params }) as Result<M>;
}
