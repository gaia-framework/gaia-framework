import { expect } from 'chai';
import { ZodError } from 'zod';
import { BackendConfigSchema } from './schema.js';

describe('Microsoft integration configuration', () => {
  const base = {
    database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
    cache: { redis: { enabled: false } },
    runtime: { deploymentMode: 'standalone', processRole: 'combined' },
  };
  it('is disabled by default and permits both personal and organization identities through common', () => {
    const parsed = BackendConfigSchema.parse({ ...base, integrations: { microsoft: {} } });

    expect(parsed.integrations?.microsoft).to.include({ enabled: false, tenantId: 'common' });
  });
  it('requires separate confidential credentials and a proper cache encryption key when enabled', () => {
    expect(() =>
      BackendConfigSchema.parse({ ...base, integrations: { microsoft: { enabled: true } } }),
    ).to.throw(ZodError);
    const microsoft = {
      enabled: true,
      oauth: {
        clientId: 'client',
        clientSecret: 'secret',
        redirectUri: 'https://api.example/integrations/microsoft/oauth/callback',
      },
      returnUris: ['gaia://oauth-callback'],
    };

    for (const oauthTokenEncryptionKey of ['', 'short', 'z'.repeat(64)])
      expect(() =>
        BackendConfigSchema.parse({
          ...base,
          integrations: { microsoft, oauthTokenEncryptionKey },
        }),
      ).to.throw('Microsoft integration requires');

    expect(
      BackendConfigSchema.parse({
        ...base,
        integrations: { microsoft, oauthTokenEncryptionKey: 'a'.repeat(64) },
      }).integrations?.microsoft?.returnUris,
    ).to.deep.equal(['gaia://oauth-callback']);
  });
  it('rejects authority injection rather than forwarding secrets to a configured host', () => {
    expect(() =>
      BackendConfigSchema.parse({
        ...base,
        integrations: { microsoft: { tenantId: 'https://evil.example' } },
      }),
    ).to.throw(ZodError);
  });
});
