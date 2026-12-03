export interface IntegrationCredentialDto {
  provider: string;
  providerAccountId: string;
  providerAccountUsername: string;
  createdAt: Date;
  scopes?: string[];
  isPrimary?: boolean;
  authType: string;
  metadata?: Record<string, any>;
}