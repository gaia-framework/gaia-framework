export interface UserRegistrationDto {
  email: string;
  password: string;
  name?: string;
}

export interface MsEntraUserRegistrationDto {
  providerUserId: string;
  providerNamespace: `entra-org:${string}` | 'entra-consumer';
  email: string;
  name?: string;
}
