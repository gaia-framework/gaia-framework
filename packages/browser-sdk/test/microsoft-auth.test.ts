import assert from 'node:assert/strict';
import test from 'node:test';
import { presentMicrosoftAuthenticationError, resolveMicrosoftAuthority, } from '../dist/index.js';

test('resolves and normalizes the backend Microsoft authority', () => {
    assert.equal(resolveMicrosoftAuthority('https://login.microsoftonline.com/ORGANIZATIONS'), 'https://login.microsoftonline.com/organizations');
});

test('rejects a configured authority that conflicts with backend policy', () => {
    assert.throws(() => resolveMicrosoftAuthority('https://login.microsoftonline.com/organizations', 'https://login.microsoftonline.com/common'), /conflicts with the backend tenant policy/);
});

test('rejects non-Microsoft authority hosts', () => {
    assert.throws(() => resolveMicrosoftAuthority('https://example.com/organizations'), /must use login\.microsoftonline\.com/);
});

test('presents cancellation without provider details', () => {
    assert.deepEqual(presentMicrosoftAuthenticationError({ errorCode: 'user_cancelled', message: 'secret detail' }), { code: 'authentication_canceled', message: 'Microsoft sign-in was canceled.' });
});

test('presents administrator consent requirements without raw AADSTS details', () => {
    assert.deepEqual(presentMicrosoftAuthenticationError(new Error('AADSTS65001 raw provider detail')), {
        code: 'msentra_admin_consent_required',
        message: 'Your Microsoft organization requires an administrator to approve GAIA before this account can be used.',
    });
});
