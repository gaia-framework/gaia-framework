import type { CurrentUser } from '../services/UserService';

export function getAdminAccountIdentity(user: CurrentUser | null) {
  const name = user?.name?.trim() || user?.email?.trim() || 'My account';
  const parts = name.split(/\s+/);
  const initials = parts.length > 1
    ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
    : name.slice(0, 2).toUpperCase();
  const role = user?.role === 'admin' ? 'Administrator'
    : user?.role ? user.role[0].toUpperCase() + user.role.slice(1) : 'Role unavailable';

  return { name, email: user?.email?.trim(), role, initials };
}
