import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { User } from '../../../user/domain/models/User.js';
import { UserAppServiceImpl } from '../../../user/application/services/UserAppServiceImpl.js';
import { AuthorizationSessionServiceImpl } from '../../application/services/sessions/AuthorizationSessionServiceImpl.js';
import { HumanAuthorizationSessionUnavailableError, type HumanAuthorizationSession } from '../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import { HumanAuthorizationSessionLookupImpl } from './HumanAuthorizationSessionLookupImpl.js';

describe('Current human session authority for GUI dispatch and publication', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  function fixture() {
    const users = sandbox.createStubInstance(UserAppServiceImpl), sessions = sandbox.createStubInstance(AuthorizationSessionServiceImpl);
    const account: User = {
      id: 'owner', status: 'active', role: 'user', type: 'user', authSessionVersion: 2,
      createdAt: new Date(), updatedAt: new Date()
    };
    users.findByUserId.callsFake(async () => ({ ...account }));
    sessions.validateActive.resolves(true);
    const principal: HumanAuthorizationSession = {
      userId: 'owner', sessionId: 'original-verified-session',
      authSessionVersion: 2, accessExpiresAt: Date.now() + 60_000
    };

    return { users, sessions, account, principal, lookup: new HumanAuthorizationSessionLookupImpl(users, sessions) };
  }
  it('validates the exact verified owner/session/version against existing authority', async () => {
    const test = fixture();
    await test.lookup.requireActive(test.principal);
    sinon.assert.calledOnceWithExactly(test.sessions.validateActive, 'original-verified-session', 'owner', 2);
  });
  it('refuses revoked sessions, changed auth version, service accounts, unavailable accounts and expired access', async () => {
    const revoked = fixture();
    revoked.sessions.validateActive.resolves(false);
    await assert.rejects(revoked.lookup.requireActive(revoked.principal), HumanAuthorizationSessionUnavailableError);
    for (const changed of [{ authSessionVersion: 3 }, { type: 'service' as const }, { status: 'pending_deletion' as const }]) {
      const test = fixture();
      Object.assign(test.account, changed);
      await assert.rejects(test.lookup.requireActive(test.principal), HumanAuthorizationSessionUnavailableError);
    }
    const expired = fixture();
    await assert.rejects(expired.lookup.requireActive({ ...expired.principal, accessExpiresAt: Date.now() - 1 }), HumanAuthorizationSessionUnavailableError);
    sinon.assert.notCalled(expired.sessions.validateActive);
  });
  it('revalidates current account/version after an awaited session check to refuse mid-check revocation', async () => {
    const test = fixture();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
    test.sessions.validateActive.callsFake(async () => {
      entered();
      await gate;
      return true;
    });
    const result = test.lookup.requireActive(test.principal), rejected = assert.rejects(result, HumanAuthorizationSessionUnavailableError);
    await started;
    test.account.authSessionVersion = 3;
    release();
    await rejected;
  });
  it('captures the verified principal before awaiting current authority', async () => {
    const test = fixture(), principal = { ...test.principal };
    const result = test.lookup.requireActive(principal);
    principal.sessionId = 'substituted-session';
    await result;
    sinon.assert.calledOnceWithExactly(test.sessions.validateActive, test.principal.sessionId, 'owner', 2);
  });
});
