import 'reflect-metadata';
import { expect } from 'chai';
import type { Knex } from 'knex';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createConfigService, loadConfigLayersFromFiles } from '../../../src/config/config.js';
import AuthTypes from '../../../src/modules/auth/infrastructure/di/types.js';
import { IntegrationTypes } from '../../../src/modules/integrations/infrastructure/di/types.js';
import { SharedTypes } from '../../../src/shared/di/types.js';

describe('Microsoft integration root composition', () => {
  it('preserves the existing Microsoft sign-in gateway and independently resolves integration services', async function() {
    // Cold TSX loading of the full provider graph can take several minutes on Windows.
    this.timeout(360000);

    const { createContainer } = await import('../../../src/infrastructure/di/inversify.config.js');

    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const encode = (value: string | Buffer) => Buffer.from(value).toString('base64');
    const baseline = loadConfigLayersFromFiles({ basePath: fileURLToPath(new URL('../../../', import.meta.url)), envName: 'test', argv: [] });
    const config = createConfigService({
      ...baseline,
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' },
      objectStorage: { enabled: false, provider: 'filesystem' },
      auth: {
        ...record(baseline.auth),
        jwtIssuer: 'https://composition.gaia.test',
        accessTokens: {
          activeKid: 'composition',
          privateKeyPemBase64: encode(keys.privateKey.export({ type: 'pkcs8', format: 'pem' })),
          publicKeysJson: JSON.stringify({ composition: encode(keys.publicKey.export({ type: 'spki', format: 'pem' })) })
        },
        refreshTokens: { hmacKey: randomBytes(32).toString('hex') },
        csrfHmacKey: randomBytes(32).toString('hex'),
      },
    });
    const container = createContainer(config);

    try {
      expect(IntegrationTypes.MicrosoftIdentityGateway).not.to.equal(
        AuthTypes.MicrosoftIdentityGateway,
      );
      const signIn = container.get<object>(AuthTypes.MicrosoftIdentityGateway);
      const integration = container.get<object>(IntegrationTypes.MicrosoftIdentityGateway);

      expect(signIn.constructor.name).to.equal('MicrosoftIdentityGatewayImpl');
      expect(signIn).to.have.property('verifyHumanCredential').that.is.a('function');
      expect(integration.constructor.name).to.equal('MsalMicrosoftIdentityGateway');
      expect(integration).to.have.property('exchangeCode').that.is.a('function');
      expect(container.getAll(AuthTypes.MicrosoftIdentityGateway)).to.have.length(1);
      expect(container.getAll(IntegrationTypes.MicrosoftIdentityGateway)).to.have.length(1);
      expect(container.get<object>(IntegrationTypes.MicrosoftGraphGateway).constructor.name).to.equal('MicrosoftGraphGatewayImpl');
      expect(container.get<object>(SharedTypes.MicrosoftIntegrationService).constructor.name).to.equal('MicrosoftIntegrationServiceImpl');
    } finally {
      const database = container.get<Knex>(SharedTypes.KnexClient);

      await database.destroy();
      await container.unbindAll();
    }
  });
});

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
