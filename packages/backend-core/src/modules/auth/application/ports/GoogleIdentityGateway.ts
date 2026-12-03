export interface VerifiedGoogleIdentity {
  subject: string;
  email: string;
  name?: string;
  hostedDomain?: string;
  recoveryEmailAuthoritative: boolean;
}

export interface GoogleIdentityGateway {
  verifyCredential(credential: string, expectedNonce?: string): Promise<VerifiedGoogleIdentity>;
}
