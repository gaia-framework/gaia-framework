import { describe, expect, it } from 'vitest';
import type { User } from '../types';
import { filterAdminUsers, userProviders } from './adminUsers';

const users: User[] = [
  { id: 'one', name: 'Preview One', email: 'one@example.test', role: 'admin', status: 'active', providers: ['email', 'google'], createdAt: '' },
  { id: 'two', name: 'Preview Two', role: 'user', status: 'pending', providers: ['apple'], createdAt: '' },
];
describe('Admin user filters', () => {
  it('combines search, role, status and any linked provider without mutating users', () => {
    expect(filterAdminUsers(users, ' ONE ', 'admin', 'active', 'google')).toEqual([users[0]]);
    expect(filterAdminUsers(users, '', 'user', '', 'google')).toEqual([]);
    expect(filterAdminUsers(users, '', '', '', '')).toEqual(users);
    expect(users[0].providers).toEqual(['email', 'google']);
  });
  it('treats an explicit empty summary as authoritative while tolerating older backends', () => {
    expect(userProviders({ ...users[0], providers: [], provider: 'email' })).toEqual([]);
    expect(userProviders({ ...users[0], providers: undefined, provider: 'email' })).toEqual(['email']);
  });
});
