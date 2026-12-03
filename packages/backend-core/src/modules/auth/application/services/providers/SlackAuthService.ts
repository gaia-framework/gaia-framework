export interface SlackIdentity {
  id: string;
  teamId?: string;
  name?: string;
  email?: string;
  emailVerified?: boolean;
}

export interface SlackAuthService {
  generateLinkAuthorizationUrl(linkToken: string, redirectUri?: string): string;
  exchangeCodeForIdentity(code: string, expectedNonce?: string): Promise<SlackIdentity>;
}