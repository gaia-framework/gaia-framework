import assert from 'node:assert/strict';
import type { GitHubInteractiveCredentialProvider } from '../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import { gitHubGrant } from '../../../proactive-intelligence/infrastructure/connected/github/GitHubDependencies.js';
import { RepositoryAction } from '../RepositoryAction.js';

const account = {
  provider: 'github',
  authType: 'oauth',
  providerAccountId: '7',
  providerAccountUsername: 'fixture',
  createdAt: new Date(0),
  isPrimary: true,
};
const framework = { id: 1, full_name: 'fixture/framework' };
const client = { id: 2, full_name: 'fixture/client' };
const replacement = { id: 3, full_name: 'Fixture/Framework' };
const grant = (repo: typeof framework) => gitHubGrant(account, '7', String(repo.id), repo.full_name);

function repository(secondPage: (typeof framework)[], allowed = [framework, client]) {
  const firstPage = Array.from({ length: 99 }, (_, i) => ({ id: i + 100, full_name: 'other/item' + i }));
  firstPage.push(framework);
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/user/repos');
    assert.equal(url.searchParams.get('sort'), 'pushed');
    return Response.json(url.searchParams.get('page') === '1' ? firstPage : secondPage);
  };
  const insights = {
    delegationRepositories: async () => allowed.map(grant),
  } as unknown as InsightService;
  const accounts = { listConnectedIntegrations: async () => ({ integrations: [account] }) };
  const credentials: GitHubInteractiveCredentialProvider = {
    async resolve(request) {
      assert.equal(request.operation, 'list', 'conflicting bindings must fail before repository access');
      return { token: 'fixture', identity: { id: '7', login: 'fixture' }, strategy: 'oauth' };
    },
  };
  return new RepositoryAction(insights, accounts, credentials, true);
}

describe('Delegation repository grants across GitHub catalog pages', () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
  });

  it('accepts repeated pages and repeated requests once per repository in requested order', async () => {
    const source = repository([framework, client]);
    const requested = ['fixture/CLIENT', framework.full_name, client.full_name];
    assert.deepEqual(await source.selected('owner', {}, requested), [grant(client), grant(framework)]);
  });

  it('cannot use two copies of one grant to cover a missing second repository', async () => {
    const source = repository([framework]);
    await assert.rejects(
      source.selected('owner', {}, [framework.full_name, client.full_name]),
      /Check GitHub access/,
    );
  });

  it('rejects conflicting repository IDs for a name before reads or writes, even with both grants', async () => {
    const source = repository([replacement], [framework, replacement]);
    await assert.rejects(source.selected('owner', {}, [framework.full_name]), /Check GitHub access/);
    for (const write of [false, true])
      await assert.rejects(source.access('owner', {}, framework.full_name, write), /Check GitHub access/);
  });

  it('does not substitute an unselected replacement for a repository on a previous page', async () => {
    const source = repository([replacement]);
    await assert.rejects(source.selected('owner', {}, [framework.full_name]), /Check GitHub access/);
  });
});
