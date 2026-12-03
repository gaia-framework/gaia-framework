import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import type { UserRepository } from '../../../../../src/modules/user/domain/ports/repositories/UserRepository.js';
import type { AllowedUserRepository } from '../../../../../src/modules/auth/domain/ports/repositories/AllowedUserRepository.js';

export interface SubagentFixtureUser {
  id: string;
  email: string;
  password: string;
}

export function validateSubagentFixtureUsers(value: unknown): asserts value is SubagentFixtureUser[] {
  assert(Array.isArray(value) && value.length >= 1 && value.length <= 5, 'Bounded disposable users required');
  const ids = new Set<string>();
  const emails = new Set<string>();

  for (const user of value) {
    assert(user && typeof user === 'object');
    assert(typeof user.id === 'string' && /^[0-9a-f-]{36}$/i.test(user.id));
    assert(typeof user.email === 'string' && /^[a-z0-9-]+@example\.test$/.test(user.email));
    assert(typeof user.password === 'string' && user.password.length >= 20 && user.password.length <= 128);
    assert(!ids.has(user.id) && !emails.has(user.email), 'Distinct disposable identities required');
    ids.add(user.id);
    emails.add(user.email);
  }
}

/** Provision isolated test identities; authentication still goes through the ordinary HTTP login. */
export async function seedSubagentFixtureUsers(value: unknown,
  users: Pick<UserRepository, 'findByUserId' | 'registerFirstPartyUser'>,
  allowed: Pick<AllowedUserRepository, 'findByEmail' | 'create'>): Promise<void> {
  validateSubagentFixtureUsers(value);

  for (const user of value) {
    const existing = await users.findByUserId(user.id);

    if (existing) {
      assert(existing.email === user.email && existing.role === 'user' && existing.type === 'user');
    } else {
      const now = new Date();
      const registered = await users.registerFirstPartyUser({
        id: user.id,
        email: user.email,
        name: 'Disposable load user',
        role: 'user',
        type: 'user',
        status: 'active',
        servicePurpose: null,
        stateVersion: 0,
        authSessionVersion: 0,
        createdAt: now,
        updatedAt: now,
      }, {
        id: randomUUID(),
        userId: user.id,
        provider: 'email',
        providerNamespace: 'global',
        providerUserId: user.email,
        email: user.email,
        passwordHash: await bcrypt.hash(user.password, 10),
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      });

      assert.equal(registered.status, 'created');
    }

    if (!await allowed.findByEmail(user.email)) await allowed.create({ email: user.email, addedAt: new Date() });
  }
}
