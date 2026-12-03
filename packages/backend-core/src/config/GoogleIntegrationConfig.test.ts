import { expect } from 'chai';
import { ZodError } from 'zod';
import { BackendConfigSchema } from './schema.js';

describe('Google integration configuration', () => {
  const base = {
    database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
    cache: { redis: { enabled: false } },
    runtime: { deploymentMode: 'standalone', processRole: 'combined' },
  };

  it('keeps Workspace integration independent from Google sign-in and disabled by default', () => {
    const defaults = BackendConfigSchema.parse({ ...base, integrations: { google: {} } });

    expect(defaults.integrations?.google?.enabled).to.equal(false);
    expect(defaults.integrations?.google?.returnUris).to.deep.equal([]);
  });

  it('requires separate OAuth credentials when enabled and preserves exact native return URIs', () => {
    expect(() => BackendConfigSchema.parse({ ...base, integrations: { google: { enabled: true } } })).to.throw(ZodError);
    const parsed = BackendConfigSchema.parse({
      ...base,
      integrations: {
        oauthTokenEncryptionKey: 'a'.repeat(64),
        google: {
          enabled: true,
          oauth: {
            clientId: 'workspace-client',
            clientSecret: 'workspace-secret',
            redirectUri: 'https://api.example/integrations/google/oauth/callback'
          },
          returnUris: ['gaia://oauth-callback', 'gaiaai://integrations'],
        }
      }
    });

    expect(parsed.integrations?.google?.returnUris).to.deep.equal(['gaia://oauth-callback', 'gaiaai://integrations']);
  });

  it('fails at startup if enabled without a valid encryption key for stored user credentials', () => {
    const google = { enabled: true, oauth: { clientId: 'client', clientSecret: 'secret', redirectUri: 'https://api.example/callback' } };

    for (const oauthTokenEncryptionKey of ['', 'short', 'z'.repeat(64)]) {
      expect(() => BackendConfigSchema.parse({ ...base, integrations: { google, oauthTokenEncryptionKey } }))
        .to.throw('Google integration requires a 64-character hexadecimal OAuth token encryption key');
    }
  });
});
