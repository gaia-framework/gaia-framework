import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { providerCredential, selectImageAcceptanceProviders } from '../../../acceptance/providers/support/ProviderAcceptanceConfiguration.ts';

describe('Opt-in provider acceptance configuration', () => {
    for (const provider of ['openai', 'meta', 'google', 'bfl'] as const) {
        it(`rejects missing ${provider} credentials before a provider client or budget is created`, () => {
            assert.throws(() => providerCredential(provider, {}), /requires explicit provider credentials/);
            assert.throws(() => providerCredential(provider, { OPENAI_API_KEY: ' ', META_API_KEY: ' ', GOOGLE_AI_API_KEY: ' ', BLACKFORESTLABS_API_KEY: ' ' }), /requires explicit provider credentials/);
        });
    }
    it('uses only the selected provider credential and trims whitespace', () => {
        const credentials = { OPENAI_API_KEY: ' synthetic-openai ', META_API_KEY: 'synthetic-meta', GOOGLE_AI_API_KEY: 'synthetic-google', BLACKFORESTLABS_API_KEY: ' synthetic-bfl ' };
        assert.equal(providerCredential('openai', credentials), 'synthetic-openai');
        assert.equal(providerCredential('meta', credentials), 'synthetic-meta');
        assert.equal(providerCredential('google', credentials), 'synthetic-google');
        assert.equal(providerCredential('bfl', credentials), 'synthetic-bfl');
        assert.throws(() => providerCredential('bfl', { OPENAI_API_KEY: 'synthetic-openai' }), /requires explicit provider credentials/);
    });
    it('keeps Black Forest Labs outside the default paid matrix and narrows explicit runs to one provider', () => {
        assert.deepEqual(selectImageAcceptanceProviders(), ['openai', 'meta', 'google']);
        for (const name of ['bfl', 'openai', 'meta', 'google']) {
            assert.deepEqual(selectImageAcceptanceProviders(name), [name]);
        }
        assert.throws(() => selectImageAcceptanceProviders('unknown'), /GAIA_IMAGE_ACCEPTANCE_PROVIDER/);
        assert.throws(() => selectImageAcceptanceProviders(''), /GAIA_IMAGE_ACCEPTANCE_PROVIDER/);
    });
});
