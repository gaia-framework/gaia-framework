/** Fresh human-session authority, never a reusable access token. */
export interface HumanSocketAuthority {
  userId: string;
  sessionId: string;
  clientId: string;
  sessionVersion: number;
  expiresAt: number;
}

export interface SocketRenewalBinding {
  connectionId: string;
  route: string;
  revision: number;
  nonce: string;
  authority: HumanSocketAuthority;
}

export interface SocketRenewalGrant {
  authority: HumanSocketAuthority;
  revision: number;
  nonce: string;
}

export interface SocketRenewalSigner {
  challenge(binding: SocketRenewalBinding): string;
  accept(grant: string, binding: SocketRenewalBinding): SocketRenewalGrant;
}
