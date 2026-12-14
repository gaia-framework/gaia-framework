import type { ConfigService } from '@gaia-framework/config';
import type { Knex } from 'knex';
import { z } from 'zod';
import type {
  GitHubInstallationOwners,
  GitHubRepositoryChange,
  GitHubRepositoryChangeListener,
} from '../../../../../shared/integrations/github/GitHubRepositoryChange.js';
import { gitHubGrant } from './GitHubDependencies.js';

const eligible = z.object({
  enabled: z.literal(true),
  paused: z.literal(false),
  categories: z.array(z.string()),
  sources: z.array(z.string()),
});

function permitted(serialized: string, grant?: string) {
  if (!grant) return false;
  try {
    const { sources, categories } = eligible.parse(JSON.parse(serialized));
    return (
      categories.includes('dependency') &&
      sources.includes(grant) &&
      (sources.includes('memory') || sources.includes('learned'))
    );
  } catch {
    return false;
  }
}

export class GitHubInsightRefresh implements GitHubRepositoryChangeListener {
  constructor(
    private readonly db: Knex,
    private readonly config: Pick<ConfigService, 'getOptionalBoolean'>,
    private readonly linkedOwners?: GitHubInstallationOwners,
    private readonly clock: () => number = Date.now,
  ) {}

  async changed(change: GitHubRepositoryChange) {
    if (
      !this.linkedOwners ||
      !this.config.getOptionalBoolean('proactiveIntelligence.enabled') ||
      this.config.getOptionalBoolean('proactiveIntelligence.githubEnabled') === false
    )
      return;
    const owners = await this.linkedOwners(change.installationId);
    if (!owners.length) return;
    const grants = new Map(
      owners.map(({ userId, createdAt, identityId }) => {
        const link = { providerAccountId: change.installationId, authType: 'app_installation', createdAt };
        return [userId, gitHubGrant(link, identityId, change.repositoryId, change.repository)] as const;
      }),
    );
    const now = this.clock();
    const accounts: { userId: string; revision: number; settings: string }[] = await this.db(
      'insight_accounts',
    )
      .whereIn('userId', [...grants.keys()])
      .where({ enabled: true })
      .where('requested', '<', now - 15000)
      .select('userId', 'settings', 'revision');
    const matches = accounts.filter((row) => permitted(row.settings, grants.get(row.userId)));
    if (!matches.length) return;
    // Coalesce bursts across processes and never revive an old grant after a preference change.
    // Only move the normal worker's clock. It must authorize and verify all evidence again.
    await this.db('insight_accounts')
      .whereIn(
        ['userId', 'revision'],
        matches.map((row) => [row.userId, row.revision]),
      )
      .where({ enabled: true })
      .where('requested', '<', now - 15000)
      .update({ due: now, requested: now });
  }
}
