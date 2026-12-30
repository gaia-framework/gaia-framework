import type { DatabaseSync } from 'node:sqlite';
import { requireCode, type Grant } from '../../../modules/code/domain/Session.js';
import { digest } from '../../../modules/code/infrastructure/persistence/Journal.js';

type Level = NonNullable<NonNullable<Grant['github']>['access']>;
type Preferences = { level: Level; repositories: Record<string, Level> };
const levels: Level[] = ['read', 'contribute', 'maintain'];

function lower(left: Level, right: Level): Level {
  return levels[Math.min(levels.indexOf(left), levels.indexOf(right))] ?? 'read';
}

function ceiling(grant: Grant): Level {
  const config = grant.github!;
  return config.access ?? (config.allowMerge === true ? 'maintain' : 'contribute');
}

/** Owner-selected ceilings for the existing GAIA integration. Never store credentials here. */
export class GithubPreferences {
  constructor(private readonly db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS code_github_preferences(owner TEXT PRIMARY KEY, settings TEXT NOT NULL)');
  }

  private read(owner: string): Preferences {
    const saved = this.db.prepare('SELECT settings FROM code_github_preferences WHERE owner=?').get(owner);
    if (!saved) return { level: 'read', repositories: {} };
    const stored: Preferences = JSON.parse(String(saved.settings));
    const repositories: Preferences['repositories'] = {};
    for (const [name, level] of Object.entries(stored.repositories)) {
      const key = name.toLowerCase();
      repositories[key] = lower(repositories[key] ?? level, level);
    }
    return { level: stored.level, repositories };
  }

  apply(grant: Grant) {
    if (grant.github?.account !== true || grant.users.length !== 1) return grant;
    const preferences = this.read(grant.users[0]);
    const requested = preferences.repositories[grant.github.repository.toLowerCase()] ?? preferences.level;
    const access = lower(ceiling(grant), requested);
    return { ...grant, github: { ...grant.github, access } };
  }

  settings(owner: string, grants: Grant[], input?: Record<string, unknown>): Preferences & {
    version: string;
    choices: Array<{ repository: string; maximum: Level; name: string; host: string }>;
  } {
    const choices = grants.filter(grant => grant.github?.account === true && grant.users.length === 1 && grant.users[0] === owner)
      .map(grant => ({ repository: grant.github!.repository.toLowerCase(), maximum: ceiling(grant), name: grant.name, host: grant.local?.label ?? 'Managed Docker' }));
    const available = new Set(choices.map(choice => choice.repository));
    const current = this.read(owner);
    const version = digest(JSON.stringify([choices, current]));
    const visible = Object.fromEntries(Object.entries(current.repositories).filter(([key]) => available.has(key)));
    if (!input) return { level: current.level, repositories: visible, version, choices };
    requireCode(input.version === version, 'Refresh GitHub permissions first.', 409);
    const level = input.level as Level;
    const selected = input.repositories as Preferences['repositories'];
    requireCode(levels.includes(level) && selected && typeof selected === 'object' && !Array.isArray(selected));
    const repositories: Preferences['repositories'] = {};
    for (const [name, value] of Object.entries(selected)) {
      const key = name.toLowerCase();
      requireCode(available.has(key) && !Object.hasOwn(repositories, key) && levels.includes(value), 'Repository unavailable.', 403);
      repositories[key] = value;
    }
    // A disconnected device cannot show its overrides. Saving another host's
    // settings must never remove a restriction or revive wider permissions.
    for (const [key, value] of Object.entries(current.repositories)) {
      if (!available.has(key)) repositories[key] = lower(value, level);
    }
    this.db.prepare('INSERT OR REPLACE INTO code_github_preferences VALUES(?,?)')
      .run(owner, JSON.stringify({ level, repositories }));
    return this.settings(owner, grants);
  }
}
