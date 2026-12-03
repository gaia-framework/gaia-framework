export interface HostedGuestIdentity { principalId: string; vmResourceId?: string }
export interface HostedGuestIdentityVerifier {
  verify(token: string): Promise<HostedGuestIdentity>;
}
