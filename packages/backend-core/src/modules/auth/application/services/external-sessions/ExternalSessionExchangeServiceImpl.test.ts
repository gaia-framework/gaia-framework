import { expect } from 'chai';
import sinon from 'sinon';
import { ExternalSessionExchangeServiceImpl } from './ExternalSessionExchangeServiceImpl.js';
import type { UserAppService } from '../../../../user/application/services/UserAppService.js';
import type { TokenService } from '../../../../../shared/interfaces/TokenService.js';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { ApiKeyAppService } from '../api-keys/ApiKeyAppService.js';

describe('ExternalSessionExchangeServiceImpl', () => {
  const actor = {
    id: 'bot-service', name: 'Bot', role: 'user' as const, type: 'service' as const,
    servicePurpose: 'bot' as const, status: 'active' as const, createdAt: new Date(), updatedAt: new Date(),
  };

  it('issues a short-lived delegated token for the linked canonical user', async () => {
    const users = {
      findByUserId: sinon.stub().resolves(actor),
      findLinkedExternalUser: sinon.stub().resolves({
        id: 'user-1', role: 'user', type: 'user', status: 'active', createdAt: new Date(), updatedAt: new Date(),
      }),
    } as unknown as UserAppService;
    const tokens = { generateBearerToken: sinon.stub().returns({ token: 'delegated', type: 'bearer' }) } as unknown as TokenService;
    const apiKeys = { findById: sinon.stub().resolves({
      id: 'key-1', userId: actor.id, authorizationMode: 'scoped',
      capabilities: ['bot:exchange-external-user', 'bot:create-link-token', 'bot:create-unlink-token'],
    }) } as unknown as ApiKeyAppService;
    const logger = { info: sinon.stub() } as unknown as LoggerService;
    const service = new ExternalSessionExchangeServiceImpl(users, apiKeys, tokens, logger);

    const result = await service.exchange({ actor, actorApiKeyId: 'key-1', provider: 'discord', providerUserId: 'external-1' });

    expect(result).to.deep.equal({
      linked: true, user: { id: 'user-1' }, access_token: 'delegated', token_type: 'bearer', expires_in: 900,
    });
    sinon.assert.calledOnceWithMatch((tokens as any).generateBearerToken, {
      sub: 'user-1', act: { sub: 'bot-service', api_key_id: 'key-1' }, token_use: 'external_service_session',
    }, 900);
  });

  it('returns the same bounded response for missing, inactive, and placeholder identities', async () => {
    const users = {
      findByUserId: sinon.stub().resolves(actor),
      findLinkedExternalUser: sinon.stub().resolves(null),
    } as unknown as UserAppService;
    const tokens = { generateBearerToken: sinon.stub() } as unknown as TokenService;
    const apiKeys = { findById: sinon.stub().resolves({
      id: 'key-1', userId: actor.id, authorizationMode: 'scoped',
      capabilities: ['bot:exchange-external-user', 'bot:create-link-token', 'bot:create-unlink-token'],
    }) } as unknown as ApiKeyAppService;
    const logger = { info: sinon.stub() } as unknown as LoggerService;
    const service = new ExternalSessionExchangeServiceImpl(users, apiKeys, tokens, logger);

    expect(await service.exchange({ actor, actorApiKeyId: 'key-1', provider: 'telegram', providerUserId: 'external-2' }))
      .to.deep.equal({ linked: false });
    sinon.assert.notCalled((tokens as any).generateBearerToken);
  });

  it('defensively refuses an inactive canonical user', async () => {
    const users = {
      findByUserId: sinon.stub().resolves(actor),
      findLinkedExternalUser: sinon.stub().resolves({
        id: 'inactive-1', role: 'user', type: 'user', status: 'pending', createdAt: new Date(), updatedAt: new Date(),
      }),
    } as unknown as UserAppService;
    const tokens = { generateBearerToken: sinon.stub() } as unknown as TokenService;
    const apiKeys = { findById: sinon.stub().resolves({
      id: 'key-1', userId: actor.id, authorizationMode: 'scoped',
      capabilities: ['bot:exchange-external-user', 'bot:create-link-token', 'bot:create-unlink-token'],
    }) } as unknown as ApiKeyAppService;
    const logger = { info: sinon.stub() } as unknown as LoggerService;
    const service = new ExternalSessionExchangeServiceImpl(users, apiKeys, tokens, logger);

    expect(await service.exchange({ actor, actorApiKeyId: 'key-1', provider: 'discord', providerUserId: 'external-4' }))
      .to.deep.equal({ linked: false });
    sinon.assert.notCalled((tokens as any).generateBearerToken);
  });

  it('rejects a non-bot service actor', async () => {
    const service = new ExternalSessionExchangeServiceImpl(
      {} as UserAppService,
      {} as ApiKeyAppService,
      {} as TokenService,
      {} as LoggerService,
    );
    let message = '';
    try {
      await service.exchange({
        actor: { ...actor, servicePurpose: 'general' }, actorApiKeyId: 'key-1', provider: 'slack', providerUserId: 'external-3',
      });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).to.equal('Bot service authorization required');
  });

  it('requires the exact active scoped credential for delegated-session reuse', async () => {
    const users = { findByUserId: sinon.stub().resolves(actor) } as unknown as UserAppService;
    const apiKeys = {
      findById: sinon.stub().resolves({
        id: 'key-1', userId: actor.id, authorizationMode: 'scoped',
        capabilities: ['bot:exchange-external-user', 'bot:create-link-token', 'bot:create-unlink-token'],
      }),
    } as unknown as ApiKeyAppService;
    const service = new ExternalSessionExchangeServiceImpl(users, apiKeys, {} as TokenService, {} as LoggerService);

    expect(await service.isDelegatedActorActive(actor.id, 'key-1')).to.equal(true);
    (apiKeys.findById as sinon.SinonStub).resolves({
      id: 'key-1', userId: actor.id, revokedAt: new Date(), authorizationMode: 'scoped',
      capabilities: ['bot:exchange-external-user', 'bot:create-link-token', 'bot:create-unlink-token'],
    });
    expect(await service.isDelegatedActorActive(actor.id, 'key-1')).to.equal(false);
  });
});
