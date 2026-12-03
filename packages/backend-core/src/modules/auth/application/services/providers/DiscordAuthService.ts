export interface DiscordIdentity {
  id: string;
  username: string;
  global_name?: string | null;
  email?: string | null;
}

export interface DiscordAuthService {
  validateConfiguration(): void;
  generateLinkAuthorizationUrl(linkToken: string, redirectUri?: string): string;
  exchangeCodeForIdentity(code: string): Promise<DiscordIdentity>;
}
