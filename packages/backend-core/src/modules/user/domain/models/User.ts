export type Role = 'user' | 'admin' | 'owner';
export type UserType = 'user' | 'service';
export type ServicePurpose = 'general' | 'bot';

export const STANDARD_PROVIDERS = [
  'email',
  'discord',
  'telegram',
  'apple',
  'google',
  'service',
  'slack',
] as const;

type StandardProvider = typeof STANDARD_PROVIDERS[number];

// Used for both standard providers and any custom string provider
export type Provider = StandardProvider | string;

export interface User {
  id: string;
  type: UserType;
  servicePurpose?: ServicePurpose | null;
  email?: string;
  status: 'pending' | 'confirmed' | 'active' | 'pending_deletion' | 'purged';
  name?: string;
  createdAt: Date;
  updatedAt: Date;
  role: Role;
  createdBy?: string;
  deletionRequestedAt?: Date | null;
  deletionScheduledForAt?: Date | null;
  purgedAt?: Date | null;
  stateVersion?: number;
  authSessionVersion?: number;
}
