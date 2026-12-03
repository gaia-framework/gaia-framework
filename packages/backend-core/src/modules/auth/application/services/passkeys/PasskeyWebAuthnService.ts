import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

export interface PasskeyCredentialDescriptor {
  id: string;
  transports?: string[];
}

export interface PasskeyStoredCredential {
  id: string;
  publicKey: string;
  counter: number;
  transports?: string[];
}

export interface PasskeyRegistrationVerificationResult {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports?: string[];
  aaguid?: string;
  backedUp: boolean;
  deviceType: string;
}

export interface PasskeyAuthenticationVerificationResult {
  credentialId: string;
  newCounter: number;
  backedUp: boolean;
  deviceType: string;
}

export interface PasskeyWebAuthnService {
  generateRegistrationOptions(input: {
    userId: string;
    userName: string;
    userDisplayName?: string;
    excludeCredentials: PasskeyCredentialDescriptor[];
  }): Promise<PublicKeyCredentialCreationOptionsJSON>;
  verifyRegistrationResponse(input: {
    response: RegistrationResponseJSON;
    expectedChallenge: string;
  }): Promise<PasskeyRegistrationVerificationResult>;
  generateAuthenticationOptions(input: {
    allowCredentials?: PasskeyCredentialDescriptor[];
    userVerification?: 'required' | 'preferred' | 'discouraged';
  }): Promise<PublicKeyCredentialRequestOptionsJSON>;
  verifyAuthenticationResponse(input: {
    response: AuthenticationResponseJSON;
    expectedChallenge: string;
    credential: PasskeyStoredCredential;
    requireUserVerification?: boolean;
  }): Promise<PasskeyAuthenticationVerificationResult>;
}
