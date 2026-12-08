import 'reflect-metadata';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { AuthMiddlewareImpl } from '../../../src/infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { TokenServiceImpl } from '../../../src/modules/auth/infrastructure/services/TokenServiceImpl.js';
import { AuthorizationSessionServiceImpl } from '../../../src/modules/auth/application/services/sessions/AuthorizationSessionServiceImpl.js';
import { BrowserSessionCookieService } from '../../../src/modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import { UserServiceImpl } from '../../../src/modules/user/domain/services/UserServiceImpl.js';
import { GitHubAppUserAuthorizationService } from '../../../src/modules/integrations/application/services/providers/GitHubAppUserAuthorizationService.js';
import { GithubIntegrationAppService } from '../../../src/modules/integrations/application/services/providers/GithubIntegrationAppService.js';
import { IntegrationsController } from '../../../src/modules/integrations/infrastructure/api/IntegrationsController.js';
import { IntegrationsRouter } from '../../../src/modules/integrations/infrastructure/api/IntegrationsRouter.js';
import { GitHubInteractiveCredentialProviderImpl } from '../../../src/modules/integrations/infrastructure/services/github/GitHubInteractiveCredentialProviderImpl.js';
import {
  githubSourceAccess,
  type GitHubWorkflowSource,
} from '../../../src/modules/workflows/infrastructure/triggers/GitHubWorkflowSource.js';
import type { OAuthToken } from '../../../src/shared/domain/models/OAuthToken.js';
import type { OAuthTokenStore } from '../../../src/shared/interfaces/OauthTokenStore.js';
import type { GitHubUserAccessGateway } from '../../../src/modules/integrations/application/ports/providers/GitHubUserAccessGateway.js';
import type { GithubAppInstallationRepository } from '../../../src/modules/integrations/domain/ports/repositories/GithubAppInstallationRepository.js';

function signIn(config: ConfigService, logger: WinstonLoggerService) {
  const keys = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const issuer = new TokenServiceImpl(
    {
      jwtIssuer: 'workflow-test',
      audience: 'gaia-api',
      activeKid: 'local',
      privateKeyPem: keys.privateKey,
      publicKeys: { local: keys.publicKey },
      accessTokenLifetimeSeconds: 60,
      clockToleranceSeconds: 0,
    },
    logger,
  );
  const users = sinon.createStubInstance(UserServiceImpl);
  const sessions = sinon.createStubInstance(AuthorizationSessionServiceImpl);
  const auth = new AuthMiddlewareImpl(
    issuer,
    null!,
    users,
    null!,
    logger,
    config,
    sessions,
    new BrowserSessionCookieService(config, sessions),
    null!,
  );
  function bearer(id: string) {
    const sid = 'session-' + id;
    users.findByUserId
      .withArgs(id)
      .resolves({
        id,
        status: 'active',
        type: 'user',
        role: 'user',
        authSessionVersion: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    sessions.validateActive.withArgs(sid, id).resolves(true);
    return (
      'Bearer ' +
      issuer.generateBearerToken({
        sub: id,
        sid,
        azp: 'gaia-web',
        scope: 'gaia:api',
        auth_time: Math.floor(Date.now() / 1000),
        amr: ['password'],
        acr: 'baseline',
        gaiaAssuranceLevel: 'baseline',
        gaiaSessionVersion: 0,
      }).token
    );
  }
  return { auth, bearer };
}

function credential(id: string, account: string, linked?: string): OAuthToken {
  return {
    id,
    userId: 'owner',
    provider: 'github',
    providerAccountId: account,
    providerAccountUsername: id,
    authType: linked === undefined ? 'app_oauth' : 'app_installation',
    ...(linked === undefined ? { accessToken: id } : { metadata: linked ? { authorizingCredentialId: linked } : {} }),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function authorityFixture() {
  const rows = [
    credential('work', '201'),
    credential('personal', '202'),
    credential('bound', '42', 'work'),
    credential('legacy', '71', ''),
    credential('ambiguous', '99', ''),
  ];
  const visible = new Map([
    ['work', ['42', '99']],
    ['personal', ['42', '71', '99', '88']],
  ]);
  const installation = (id: string) => ({
    id,
    accountLogin: 'org-' + id,
    accountId: id,
    accountType: 'Organization',
    permissions: {},
  });
  const tokens = {
    getTokens: async (user: string, provider: string, id?: string) =>
      rows.filter((row) => row.userId === user && row.provider === provider && (!id || row.providerAccountId === id)),
    updateCredentialMetadata: async (row: OAuthToken, value: object) => Object.assign(row, { metadata: value }),
  } as OAuthTokenStore;
  const repo = {
    id: '431',
    owner: 'org',
    name: 'demo',
    fullName: 'org/demo',
    private: true,
    htmlUrl: '',
    canRead: true,
    canWrite: true,
  };
  const listRepositories = sinon
    .stub()
    .callsFake(async (token: string, id: string) => (token === 'work' && id === '42' ? [repo] : []));
  const gateway = {
    listInstallations: async (token: string) => (visible.get(token) ?? []).map(installation),
    listInstallationRepositories: listRepositories,
  } as unknown as GitHubUserAccessGateway;
  const global = { get: async () => ({ status: 'active' }) } as unknown as GithubAppInstallationRepository;
  const authority = new GitHubAppUserAuthorizationService(tokens, gateway, global);
  return { authority, rows, visible, tokens, repo, listRepositories };
}

describe('signed-in GitHub workflow installation authority', () => {
  it('uses the same exact grant across HTTP discovery, admission and provider dispatch', async () => {
    const fixture = authorityFixture();
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('integrations.github.enabled').returns(true);
    config.getOptionalString.callsFake((path) =>
      String(path).startsWith('integrations.github.') ? 'fixture' : undefined,
    );
    config.getOptionalString.withArgs('auth.accessTokens.audience').returns('gaia-api');
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const { auth, bearer } = signIn(config, logger);
    const service = new GithubIntegrationAppService(
      null!,
      logger,
      null!,
      config,
      null!,
      fixture.tokens,
      null!,
      fixture.authority,
      null!,
    );
    const controller = new IntegrationsController(null!, logger, null!, config, null!, service, null!, null!);
    const app = express().use(new IntegrationsRouter(controller, auth, config, logger).router);
    const url = '/github/app/installations';
    const owner = bearer('owner');
    await request(app)
      .get(url + '?scope=linked')
      .expect(401);
    await request(app)
      .get(url + '?scope=linked')
      .set('Authorization', bearer('other-owner'))
      .expect(200, { installations: [] });
    const catalog = () =>
      request(app)
        .get(url + '?scope=linked')
        .set('Authorization', owner)
        .expect(200);
    assert.deepEqual(
      (await catalog()).body.installations.map((item: { id: string }) => item.id),
      ['42', '71'],
    );
    assert.equal(fixture.rows.find((row) => row.id === 'legacy')?.metadata?.authorizingCredentialId, 'personal');
    const settings = await request(app).get(url).set('Authorization', owner).expect(200);
    assert.deepEqual(settings.body.installations.map((item: { id: number }) => item.id).sort(), [42, 71, 88]);
    assert.equal((await fixture.authority.requireInstallation('owner', '88')).credential.id, 'personal');
    await assert.rejects(fixture.authority.requireInstallation('owner', '99'), /Reconnect GitHub/);
    assert.equal((await fixture.authority.requireInstallation('owner', '99', 'work')).credential.id, 'work');
    await request(app)
      .get(url + '?scope=other')
      .set('Authorization', owner)
      .expect(400);
    const repos = (id: string) =>
      request(app)
        .get(url + '/' + id + '/repositories')
        .set('Authorization', owner);
    await repos('88').expect(403);
    await repos('99').expect(403);
    await repos('42').expect(200, { repositories: [{ id: '431', fullName: 'org/demo' }] });
    const source: GitHubWorkflowSource = {
      kind: 'github_webhook',
      installationId: '42',
      repository: 'org/demo',
      repositoryId: '431',
      event: 'pull_request',
    };
    const checkTrigger = githubSourceAccess(fixture.authority);
    await checkTrigger('owner', source);
    const dispatcher = new GitHubInteractiveCredentialProviderImpl(fixture.tokens, fixture.authority);
    const target = {
      userId: 'owner',
      operation: 'write' as const,
      installation: { id: '42', repositoryId: '431' },
      repository: { owner: 'org', name: 'demo' },
    };
    assert.equal(
      (await dispatcher.resolve(target)).grantIdentity,
      JSON.stringify(['bound', '42', '431', 'work', '201']),
    );
    assert.deepEqual(
      fixture.listRepositories.getCalls().map((call) => call.args),
      Array(3).fill(['work', '42']),
    );
    fixture.visible.set('work', ['99']);
    assert.deepEqual(
      (await catalog()).body.installations.map((item: { id: string }) => item.id),
      ['71'],
    );
    await repos('42').expect(403);
    await assert.rejects(checkTrigger('owner', source), /repository access/);
    await assert.rejects(dispatcher.resolve(target));
    assert.equal(fixture.listRepositories.callCount, 3);
  });
});
