import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import sinon from 'sinon';
import { seedSubagentFixtureUsers, validateSubagentFixtureUsers } from '../../../integration/subagents/support/backend/SubagentFixtureUsers.ts';

describe('Disposable multiuser fixture provisioning', () => {
  const identity = () => ({ id: randomUUID(), email: 'load-test@example.test', password: 'Disposable-fixture-password-123!' });

  it('rejects external addresses, duplicate identities and unbounded user counts before provisioning', () => {
    const user = identity();

    for (const value of [[{ ...user, email: 'external@example.com' }], [user, user], [],
    Array.from({ length: 6 }, () => identity()), [{ ...user, id: 'not-a-uuid' }]])
      assert.throws(() => validateSubagentFixtureUsers(value));
  });

  it('creates only an ordinary verified user with a hashed password and explicit restricted-mode allowance', async () => {
    const user = identity();
    const users = {
      findByUserId: sinon.stub().resolves(null),
      registerFirstPartyUser: sinon.stub().resolves({ status: 'created' })
    };
    const allowed = { findByEmail: sinon.stub().resolves(null), create: sinon.stub().resolves() };

    await seedSubagentFixtureUsers([user], users, allowed);

    const [record, credential] = users.registerFirstPartyUser.firstCall.args;

    assert.equal(record.role, 'user');
    assert.equal(record.status, 'active');
    assert.equal(credential.userId, user.id);
    assert.equal(credential.provider, 'email');
    assert(credential.verifiedAt instanceof Date);
    assert.notEqual(credential.passwordHash, user.password);
    assert(await bcrypt.compare(user.password, credential.passwordHash));
    sinon.assert.calledOnce(allowed.create);
    assert.equal(allowed.create.firstCall.args[0].email, user.email);
  });

  it('repairs an interrupted allowance write without changing an existing identity or password', async () => {
    const user = identity();
    const users = {
      findByUserId: sinon.stub().resolves({ ...user, role: 'user', type: 'user' }),
      registerFirstPartyUser: sinon.stub()
    };
    const allowed = { findByEmail: sinon.stub().resolves(null), create: sinon.stub().resolves() };

    await seedSubagentFixtureUsers([user], users, allowed);

    sinon.assert.notCalled(users.registerFirstPartyUser);
    sinon.assert.calledOnce(allowed.create);
  });

  it('refuses to reuse a privileged or differently owned pre-existing identity', async () => {
    const user = identity();
    const users = {
      findByUserId: sinon.stub().resolves({ ...user, role: 'owner', type: 'user' }),
      registerFirstPartyUser: sinon.stub()
    };
    const allowed = { findByEmail: sinon.stub(), create: sinon.stub() };

    await assert.rejects(seedSubagentFixtureUsers([user], users, allowed));

    sinon.assert.notCalled(users.registerFirstPartyUser);
    sinon.assert.notCalled(allowed.create);
  });
});
