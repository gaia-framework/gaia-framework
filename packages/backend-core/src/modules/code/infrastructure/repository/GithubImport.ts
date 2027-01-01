import { validGithubDestination, validTaskBranch } from '@gaia-framework/action-executor-core/checkout';
import { CodeError, requireCode } from '../../domain/Session.js';
import type { GitHubInteractiveCredential, GitHubInteractiveCredentialProvider } from '../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import { command } from './RepositoryCommand.js';

export type GithubChoice = { repository: string; repositoryId: string; branch: string; private: boolean };
type Metadata = {
  id?: number; full_name?: string; default_branch?: string; private?: boolean;
  archived?: boolean; disabled?: boolean;
};
const reconnect = 'Check repository access or reconnect GitHub in GAIA integrations.';
const unavailable = 'Cannot reach GitHub. Try again later.';

function choice(row: Metadata): GithubChoice | undefined {
  if (!row || !validGithubDestination(row.full_name) || !Number.isSafeInteger(row.id) || !row.id || row.id < 0 ||
      !validTaskBranch(row.default_branch, '') || typeof row.private !== 'boolean' || row.disabled || row.archived) return;
  return { repository: row.full_name, repositoryId: String(row.id), branch: row.default_branch, private: row.private };
}

async function api(token: string, path: string) {
  const result = await fetch('https://api.github.com/' + path, {
    redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
  }).catch(() => undefined);
  requireCode(result, unavailable, 502);
  if (result.status === 429 || result.headers.get('x-ratelimit-remaining') === '0' && !result.ok)
    throw new CodeError(429, 'GitHub request limit reached. Try again later.');
  if (result.status >= 300 && result.status < 400) throw new CodeError(409, 'Repository moved. Reload the list.');
  if ([401, 403, 404].includes(result.status)) throw new CodeError(403, reconnect);
  requireCode(result.ok, unavailable, 502);
  return result.json().catch(() => { throw new CodeError(502, unavailable); });
}

function valid(credential?: GitHubInteractiveCredential): credential is GitHubInteractiveCredential {
  return !!credential?.token && (!credential.expiresAt || credential.expiresAt.getTime() > Date.now() + 30000);
}

/** Resolve through the user's primary GAIA connection. Never accept a client URL, token or Git flags. */
export class GithubImport {
  constructor(private readonly credentials: GitHubInteractiveCredentialProvider, private readonly owner: string) {}

  private async page(credential: GitHubInteractiveCredential, page: number): Promise<Metadata[]> {
    const app = credential.strategy === 'github_app_user';
    if (app) requireCode(credential.installationId && /^[1-9]\d*$/.test(credential.installationId), reconnect, 403);
    const base = app ? 'user/installations/' + credential.installationId + '/repositories?' : 'user/repos?sort=full_name&direction=asc&';
    const data = await api(credential.token, base + 'per_page=100&page=' + page);
    const entries = app ? (data as { repositories?: unknown } | null)?.repositories : data;
    requireCode(Array.isArray(entries) && entries.length <= 100, unavailable, 502);
    return entries;
  }

  private async readPage(credential: GitHubInteractiveCredential, page: number) {
    try {
      return await this.page(credential, page);
    } catch (error) {
      if (error instanceof CodeError && error.status === 403) return undefined;
      throw error;
    }
  }

  async list(query: string, page: number, include: (row: GithubChoice) => boolean) {
    const credential = await this.credentials.resolve({ userId: this.owner, operation: 'list' }).catch(() => undefined);
    if (!valid(credential)) return { connected: false, available: [], hasMore: false };
    const available: GithubChoice[] = [];
    const size = 25;
    const skip = (page - 1) * size;
    const seen = new Set<string>();
    const matches = (item: GithubChoice) =>
      include(item) && item.repository.toLowerCase().includes(query) && !seen.has(item.repositoryId);
    for (let i = 1; i <= 100; i++) {
      const rows = await this.readPage(credential, i);
      if (!rows) return { connected: false, available: [], hasMore: false };
      for (const row of rows) {
        const item = choice(row);
        if (!item || !matches(item)) continue;
        seen.add(item.repositoryId);
        available.push(item);
      }
      if (available.length > skip + size) return { connected: true, available: available.slice(skip, skip + size), hasMore: true };
      if (rows.length < 100) break;
    }
    return { connected: true, available: available.slice(skip), hasMore: false };
  }

  private async inspect(repository: string, repositoryId: string) {
    const [owner, name] = repository.split('/');
    const issued = await this.credentials.resolve({ userId: this.owner, operation: 'read', repository: { owner, name } })
      .catch(() => undefined);
    requireCode(valid(issued), reconnect, 403);
    const data = await api(issued.token, 'repos/' + repository) as Metadata;
    const entry = choice(data);
    requireCode(entry?.repositoryId === repositoryId && entry.repository.toLowerCase() === repository.toLowerCase(),
      'Repository unavailable or changed. Reload the list.', 409);
    return { entry, token: issued.token };
  }

  async download(directory: string, destination: string, repository: string, repositoryId: string,
    previous?: string, run: typeof command = command) {
    requireCode(validGithubDestination(repository) && /^[1-9]\d*$/.test(repositoryId), 'Choose a GitHub repository.', 422);
    const { entry, token } = await this.inspect(repository, repositoryId);
    const githubAuth = 'Basic ' + Buffer.from('x-access-token:' + token).toString('base64');
    const options = ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
      '-c', 'fetch.fsckObjects=true', '-c', 'transfer.fsckObjects=true'];
    // Only the server's previous private snapshot for this repository can
    // supply objects. Dissociate before the atomic swap deletes that snapshot.
    const reference = previous ? ['--reference-if-able', previous, '--dissociate'] : [];
    await run('git', [...options, 'clone', '--bare', '--no-tags', '--no-recurse-submodules', '--template=', ...reference, '--',
      'https://github.com/' + entry.repository + '.git', destination], directory, '', undefined, undefined, { githubAuth })
      .catch(() => { throw new CodeError(502, 'GitHub clone failed. Check repository access and server storage.'); });
    const ref = 'refs/heads/' + entry.branch;
    const revision = await command('git', ['rev-parse', '--verify', ref + '^{commit}'], destination)
      .then(result => result.toString().trim()).catch(() => '');
    requireCode(/^[a-f0-9]{40}$/.test(revision), 'The default branch has no commits. Push a commit first.', 409);
    const latest = await this.inspect(repository, repositoryId);
    requireCode(entry.branch === latest.entry.branch && entry.private === latest.entry.private,
      'Repository changed during import. Refresh and try again.', 409);
    return { ...latest.entry, revision };
  }
}
