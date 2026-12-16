import { z } from 'zod';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { reader } from '../release/GitHub.js';

export const changed = () =>
  new AppError(409, 'The GitHub target changed or could not be verified. Check it before continuing.');
export const number = z.int().positive();
export const user = z.object({ id: number });
export interface Access {
  token: string;
  info: { id: number; full_name: string; private: boolean };
  login: string;
  authorId: string;
  grant: string;
}

/** Never retry a write here. A timeout is an unknown outcome, including a missing response body. */
export class Remote {
  readonly read;
  beforeWrite?: () => Promise<void>;
  readonly signal = AbortSignal.timeout(150000);
  constructor(
    readonly account: Access,
    private readonly fence?: (verifyTarget?: () => Promise<void>) => Promise<void>,
  ) {
    this.read = reader(account.info.full_name, account.token, this.signal);
  }
  get identity() {
    const { info, login, authorId } = this.account;
    return (
      (info.private ? 'Private' : 'PUBLIC') +
      ' ' +
      info.full_name +
      ' (repository ' +
      info.id +
      ') as ' +
      login +
      ' (GitHub ID ' +
      authorId +
      '). '
    );
  }
  private request(path: string, method: string, body?: object) {
    return fetch('https://api.github.com/repos/' + this.account.info.full_name + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(15000)]),
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        Authorization: 'Bearer ' + this.account.token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
        'User-Agent': 'GAIA-Activity',
        'Content-Type': 'application/json',
      },
    });
  }
  async requireAbsent(path: string) {
    const response = await this.request(path, 'GET');
    await response.body?.cancel();
    if (response.status !== 404) throw changed();
  }
  async write<T>(
    path: string,
    method: 'POST' | 'PATCH' | 'PUT',
    body: object,
    shape: z.ZodType<T>,
  ): Promise<T> {
    if (!this.fence) throw changed();
    await this.fence(this.beforeWrite);
    const response = await this.request(path, method, body);
    if (!response.ok) throw changed();
    const raw = await response.text();
    return shape.parse(raw ? JSON.parse(raw) : null);
  }
}
