export interface TelegramIdentity {
  id: string;
  username?: string;
  name?: string;
  picture?: string;
  phoneNumber?: string;
}

export interface TelegramAuthService {
  generateLinkAuthorizationUrl(linkToken: string, redirectUri?: string): string;
  exchangeCodeForIdentity(code: string, expectedNonce?: string): Promise<TelegramIdentity>;
}