import { validGithubDestination } from '@gaia-framework/action-executor-core/checkout';
import { createHash } from 'node:crypto';
import { basename, relative } from 'node:path';
import type { StartLocalAgentOptions } from '../runtime/types.js';
import { guard, settings, within, type LocalGrant } from './Grant.js';

export function trustedEndpoint(endpoint: string, api = false) {
  const url = URL.parse(endpoint);
  if (!url || url.username || url.password || url.hash) return false;
  if (api && !['https:', 'http:'].includes(url.protocol)) return false;
  return url.protocol === 'https:' || url.protocol === 'wss:' ||
    (['http:', 'ws:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
}

export function folderRegistrationConfig(options: Omit<StartLocalAgentOptions, 'sessionId'>) {
  if (!options.registerCodeFolders && !options.allowCodeSystemAccess && !options.allowCodeBranches) return;
  if (options.transport === 'mqtt' || options.runtimeTransport?.kind === 'mqtt') {
    throw new Error('Code folder registration requires WebSocket transport. MQTT is unsupported.');
  }
  if (!options.codeConfig?.trim() || !trustedEndpoint(options.backendApiUrl, true) ||
      (options.backendWsUrl !== undefined && !trustedEndpoint(options.backendWsUrl))) {
    throw new Error('Connect a Code configuration over TLS or loopback to register folders.');
  }
  return options.codeConfig;
}

function approvedOrigin(grant: LocalGrant) {
  if (grant.folder) return within(grant.folder, grant.repository) && !grant.githubRepository;
  return !!grant.check?.trim() && !!grant.githubRepository && validGithubDestination(grant.githubRepository);
}

function describe(handle: string, grant: LocalGrant, roots: string[], shell: boolean) {
  guard(approvedOrigin(grant) && !grant.debug && (!grant.githubRepository || shell) &&
    [grant.repository, grant.worktrees].every(path => roots.some(root => relative(root, path) === '')));
  const path = process.platform === 'win32' ? grant.repository.replaceAll('\\', '/').toLowerCase() : grant.repository;
  return {
    handle, revision: grant.revision, branch: grant.branch, name: basename(grant.repository),
    pathHash: createHash('sha256').update(path).digest('hex'),
    hasCheck: shell && !!grant.check,
    ...(grant.githubRepository ? { githubRepository: grant.githubRepository } : {}),
  };
}

// One runtime per authenticated socket. The server never receives a device
// grant key. A session key is valid only for the exact advertised revisions.
export class FolderConnection {
  private readonly revisions = new Map<string, string>();
  private key?: Buffer;
  private previous?: string;
  // Each socket gets a fresh signing key. Keep only the grant identity across service retries.
  constructor(private readonly consent: { value?: string } = {}) {}

  async offer(config: string, roots: string[], shell: boolean, full = false, allowBranches = false) {
    guard(roots.length > 0 && !roots.includes('*'));
    const { grants } = await settings(config);
    const rows = Object.entries(grants);
    guard(rows.length <= 128 && (rows.length <= 1 || rows.every(([, grant]) => !!grant.folder)));
    const repositories = rows.map(([handle, grant]) => ({ ...describe(handle, grant, roots, shell), ...(allowBranches ? { allowBranches: true } : {}), ...(full && shell ? { full: true } : {}) }));
    const manifest = JSON.stringify(repositories);
    // Keep the export decision bound to the exact reviewed connection. Empty
    // manifests revoke immediately. A replacement requires fresh consent.
    const scope = repositories[0]?.githubRepository ? manifest : 'folders';
    if (this.consent.value && this.consent.value !== 'folders' && !rows.length) this.consent.value = 'revoked';
    if (rows.length) guard(this.consent.value === undefined || this.consent.value === scope);
    this.consent.value ??= scope;
    if (this.previous === manifest) return;
    this.clear();
    this.previous = manifest;
    for (const entry of repositories) this.revisions.set(entry.handle, JSON.stringify([entry.revision, entry.githubRepository]));
    return { type: 'local_agent_code_folders', payload: { repositories } };
  }

  accept(value: unknown) {
    if (!this.previous || typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return false;
    this.key?.fill(0);
    this.key = Buffer.from(value, 'hex');
    return true;
  }

  signingKey(handle: string, grant: LocalGrant) {
    guard(this.key && approvedOrigin(grant) && !grant.debug &&
      this.revisions.get(handle) === JSON.stringify([grant.revision, grant.githubRepository]));
    return this.key;
  }

  clear() {
    this.key?.fill(0);
    this.key = undefined;
    this.revisions.clear();
    this.previous = undefined;
  }
}
