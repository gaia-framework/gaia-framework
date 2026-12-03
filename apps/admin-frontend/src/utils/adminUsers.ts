import type { User } from '../types';

const PROVIDER_LABELS: Record<string, string> = { msentra: 'Microsoft', google: 'Google', apple: 'Apple', email: 'Email', discord: 'Discord', telegram: 'Telegram', slack: 'Slack' };
export function providerLabel(provider: string) {
  return Object.hasOwn(PROVIDER_LABELS, provider) ? PROVIDER_LABELS[provider] : provider;
}
export function userProviders(user: User): string[] {
  return [...new Set(user.providers ?? (user.provider ? [user.provider] : []))].sort((left, right) => left.localeCompare(right));
}
export function filterAdminUsers(users: User[], search: string, role: string, status: string, provider: string) {
  const query = search.trim().toLowerCase();
  return users.filter(user => [user.id, user.name, user.email].some(value => value?.toLowerCase().includes(query))
    && (!role || (user.role ?? 'user') === role)
    && (!status || user.status === status)
    && (!provider || userProviders(user).includes(provider)));
}
