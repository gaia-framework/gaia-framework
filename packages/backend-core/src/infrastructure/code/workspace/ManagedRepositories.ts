import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { requireCode, type Config, type Grant } from '../../../modules/code/domain/Session.js';
import type { GithubChoice, GithubImport } from '../../../modules/code/infrastructure/repository/GithubImport.js';

type Policy = NonNullable<Config['managedRepositories']>[number];
type Imported = GithubChoice & { targetId: string; revision: string; updatedAt: string };
type RecordRow = Imported & { owner: string; snapshot: string };
type Input = Record<string, unknown>;
type Importer = Pick<GithubImport, 'list' | 'download'>;

const unavailable = 'Managed repository imports are unavailable.';
const changed = 'Repository changed. Reload the list.';
const maxCount = (policy: Policy) => policy.limit ?? 25;

export function importPolicy(config: Config, owner: string) {
  const policies = config.managedRepositories?.filter(p => p.owner === owner);
  if (policies?.length !== 1) return;
  const policy = policies[0];
  if (!owner || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(policy.repositoryGroup ?? '') ||
    !Number.isSafeInteger(maxCount(policy)) || maxCount(policy) < 1 || maxCount(policy) > 128 ||
    (policy.githubOwners !== undefined && (!Array.isArray(policy.githubOwners) ||
      !policy.githubOwners.every(name => typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(name))))) return;
  return policy;
}

function permits(policy: Policy, repository: string) {
  const name = repository.split('/')[0].toLowerCase();
  return policy.githubOwners === undefined || policy.githubOwners.some(item => item.toLowerCase() === name);
}

function publicEntry(row: RecordRow): Imported {
  const { targetId, repositoryId, branch, revision, repository, updatedAt } = row;
  return { targetId, repositoryId, branch, revision, repository, updatedAt, private: row.private };
}

function source(config: Config, snapshot: string) {
  requireCode(/^[0-9a-f-]{36}$/.test(snapshot), unavailable, 503);
  return join(config.directory, 'managed-' + snapshot + '.git');
}

function toGrant(config: Config, row: RecordRow, policy: Policy): Grant {
  const github = policy.github;
  return {
    id: row.targetId, managedRepositoryId: row.repositoryId, name: row.repository,
    branch: row.branch, users: [row.owner], source: source(config, row.snapshot), baseBranches: ['*'],
    test: policy.test?.trim() ?? '', repositoryGroup: policy.repositoryGroup, interactive: true,
    allowFullAccess: policy.allowFullAccess === true,
    github: {
      repository: row.repository, account: true, access: github?.access ?? 'read',
      paired: github?.paired === true, allowChatDraft: github?.allowChatDraft === true,
      allowChatPush: github?.allowChatPush === true, allowChatReady: github?.allowChatReady === true,
      allowChatMerge: github?.allowChatMerge === true, allowMerge: github?.allowMerge === true,
      automation: github?.automation,
    },
  };
}

/** Private, per-user sources. An import never edits the operator's configuration. */
export class ManagedRepositories {
  private readonly busy = new Set<string>();

  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS code_managed_repositories(
      owner TEXT NOT NULL, id TEXT PRIMARY KEY, repositoryId TEXT NOT NULL, repository TEXT NOT NULL COLLATE NOCASE,
      metadata TEXT NOT NULL, UNIQUE(owner, repositoryId), UNIQUE(owner, repository))`);
  }

  private rows(owner?: string) {
    const statement = 'SELECT metadata FROM code_managed_repositories';
    const rows = owner ? this.db.prepare(statement + ' WHERE owner=? ORDER BY repository').all(owner) :
      this.db.prepare(statement).all();
    return rows.map(row => JSON.parse(String(row.metadata)) as RecordRow);
  }

  targets(config: Config): Grant[] {
    if (!config.managedRepositories?.length) return [];
    const result: Grant[] = [];
    for (const row of this.rows()) {
      const policy = importPolicy(config, row.owner);
      if (policy && permits(policy, row.repository) && !config.targets.some(g => g.id === row.targetId))
        result.push(toGrant(config, row, policy));
    }
    return result;
  }

  async list(policy: Policy, input: Input, github: Importer) {
    const q = input.q ?? '';
    const page = input.page ?? '1';
    requireCode(typeof q === 'string' && q.length <= 100 && typeof page === 'string' &&
      /^[1-9]\d{0,3}$/.test(page) && Number(page) <= 1000, 'Invalid search or page.', 422);
    const imported = this.rows(policy.owner).map(publicEntry);
    const owned = new Set(imported.map(row => row.repositoryId));
    const result = await github.list(q.trim().toLowerCase(), Number(page),
      row => !owned.has(row.repositoryId) && permits(policy, row.repository));
    return { ...result, imported, page: Number(page), limit: maxCount(policy) };
  }

  async update(config: Config, policy: Policy, body: Input, github: Importer,
    verify: () => Promise<void>, active: (id: string) => boolean) {
    const { owner } = policy;
    requireCode(!this.busy.has(owner), 'Another import is in progress.', 409);
    this.busy.add(owner);
    try {
      const entries = this.rows(owner);
      const { action } = body;
      const adding = action === 'import';
      const keys = adding ? ['action', 'repository', 'repositoryId'] : ['action', 'targetId', 'revision'];
      requireCode((adding || action === 'remove' || action === 'refresh') &&
        Object.keys(body).every(key => keys.includes(key)), 'Invalid repository action.', 422);
      const previous = adding ? undefined : entries.find(row => row.targetId === body.targetId);
      if (!adding) {
        requireCode(previous && previous.revision === body.revision, changed, 409);
        requireCode(!active(previous.targetId), 'Wait for active tasks to finish.', 409);
        if (action === 'remove') {
          this.db.prepare('DELETE FROM code_managed_repositories WHERE owner=? AND id=?').run(owner, previous.targetId);
          await this.discard(config, previous.snapshot);
          return { ok: true };
        }
      }
      const repository = previous?.repository ?? body.repository;
      const repositoryId = previous?.repositoryId ?? body.repositoryId;
      requireCode(typeof repository === 'string' && typeof repositoryId === 'string', 'Choose a repository.', 422);
      requireCode(permits(policy, repository), 'This GitHub owner is not enabled for imports.', 403);
      if (adding) {
        requireCode(entries.length < maxCount(policy), 'Remove a repository before importing another.', 409);
        requireCode(!entries.some(row => row.repositoryId === repositoryId ||
          row.repository.toLowerCase() === repository.toLowerCase()), 'Already imported. Refresh the list.', 409);
      }
      await this.install(config, owner, repository, repositoryId, previous, github, async () => {
        await verify();
        requireCode(!previous || !active(previous.targetId), 'Wait for active tasks to finish.', 409);
      });
      return { ok: true };
    } finally {
      this.busy.delete(owner);
    }
  }

  private async install(config: Config, owner: string, repository: string, repositoryId: string,
    previous: RecordRow | undefined, github: Importer, verify: () => Promise<void>) {
    const snapshot = randomUUID();
    const id = previous?.targetId ?? 'managed-' + randomUUID();
    try {
      const data = await github.download(config.directory, source(config, snapshot), repository, repositoryId,
        previous ? source(config, previous.snapshot) : undefined);
      requireCode(!previous || previous.branch === data.branch && previous.repository === data.repository,
        'The name or default branch changed. Remove and reimport to use it.', 409);
      await verify();
      const entry: RecordRow = { ...data, owner, targetId: id, snapshot, updatedAt: new Date().toISOString() };
      // Publish one complete source, never a half-updated set of branches.
      this.db.prepare(`INSERT INTO code_managed_repositories(owner,id,repositoryId,repository,metadata) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata WHERE owner=excluded.owner`)
        .run(owner, id, repositoryId, repository, JSON.stringify(entry));
    } catch (error) {
      await this.discard(config, snapshot);
      throw error;
    }
    if (previous) await this.discard(config, previous.snapshot);
  }

  private async discard(config: Config, snapshot: string) {
    // Revocation takes effect in the journal first, even if a file is still open on the host.
    await rm(source(config, snapshot), { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
  }
}
