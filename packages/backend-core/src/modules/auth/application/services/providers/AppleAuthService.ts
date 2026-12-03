import jwt from 'jsonwebtoken';

export interface AppleAuthService {
  generateAuthUrl(state: string): string;
  createAppleClientSecret(): string;
  exchangeCodeForTokens(code: string): Promise<any>;
  decodeIdToken(id_token: string): jwt.JwtPayload;
  verifyIdToken(idToken: string, expectedNonce?: string): Promise<jwt.JwtPayload>;
}
