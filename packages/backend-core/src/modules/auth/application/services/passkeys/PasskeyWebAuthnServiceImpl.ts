import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { ConfigService } from '@gaia-framework/config';
import { createAndroidWebAuthnOrigins } from '../../../domain/models/AndroidAppIdentity.js';
import {
  PasskeyAuthenticationVerificationResult,
  PasskeyRegistrationVerificationResult,
  PasskeyWebAuthnService,
} from './PasskeyWebAuthnService.js';

@injectable()
export class PasskeyWebAuthnServiceImpl implements PasskeyWebAuthnService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  async generateRegistrationOptions(input: {
    userId: string;
    userName: string;
    userDisplayName?: string;
    excludeCredentials: { id: string; transports?: string[] }[];
  }) {
    return generateRegistrationOptions({
      rpID: this.getRpId(),
      rpName: this.configService.getOptionalString('auth.webauthn.rpName') ?? 'GAIA Framework',
      userID: Buffer.from(input.userId, 'utf8'),
      userName: input.userName,
      userDisplayName: input.userDisplayName ?? input.userName,
      timeout: this.configService.getOptionalNumber('auth.webauthn.timeoutMs') ?? 60000,
      attestationType: this.getAttestationType(),
      excludeCredentials: input.excludeCredentials.map((credential) => ({
        id: credential.id,
        transports: credential.transports as any,
      })),
      authenticatorSelection: {
        residentKey: this.configService.getOptionalBoolean('auth.webauthn.allowDiscoverableCredentials') === false
          ? 'discouraged'
          : 'preferred',
        userVerification: this.getUserVerification(),
      },
      preferredAuthenticatorType: 'localDevice',
    });
  }

  async verifyRegistrationResponse(input: {
    response: any;
    expectedChallenge: string;
  }): Promise<PasskeyRegistrationVerificationResult> {
    const verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: this.getAllowedOrigins(),
      expectedRPID: this.getRpId(),
      requireUserVerification: true,
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw new Error('Passkey registration could not be verified');
    }

    return {
      credentialId: verification.registrationInfo.credential.id,
      publicKey: Buffer.from(verification.registrationInfo.credential.publicKey).toString('base64url'),
      counter: verification.registrationInfo.credential.counter,
      transports: verification.registrationInfo.credential.transports,
      aaguid: verification.registrationInfo.aaguid,
      backedUp: verification.registrationInfo.credentialBackedUp,
      deviceType: verification.registrationInfo.credentialDeviceType,
    };
  }

  async generateAuthenticationOptions(input: {
    allowCredentials?: { id: string; transports?: string[] }[];
    userVerification?: 'required' | 'preferred' | 'discouraged';
  }) {
    return generateAuthenticationOptions({
      rpID: this.getRpId(),
      allowCredentials: input.allowCredentials?.length
        ? input.allowCredentials.map((credential) => ({
          id: credential.id,
          transports: credential.transports as any,
        }))
        : undefined,
      timeout: this.configService.getOptionalNumber('auth.webauthn.timeoutMs') ?? 60000,
      userVerification: input.userVerification ?? 'required',
    });
  }

  async verifyAuthenticationResponse(input: {
    response: any;
    expectedChallenge: string;
    credential: { id: string; publicKey: string; counter: number; transports?: string[] };
    requireUserVerification?: boolean;
  }): Promise<PasskeyAuthenticationVerificationResult> {
    const verification = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: this.getAllowedOrigins(),
      expectedRPID: this.getRpId(),
      credential: {
        id: input.credential.id,
        publicKey: Buffer.from(input.credential.publicKey, 'base64url'),
        counter: input.credential.counter,
        transports: input.credential.transports as any,
      },
      requireUserVerification: input.requireUserVerification ?? true,
    });

    if (!verification.verified) {
      throw new Error('Passkey authentication could not be verified');
    }

    return {
      credentialId: verification.authenticationInfo.credentialID,
      newCounter: verification.authenticationInfo.newCounter,
      backedUp: verification.authenticationInfo.credentialBackedUp,
      deviceType: verification.authenticationInfo.credentialDeviceType,
    };
  }

  private getRpId(): string {
    const rpId = this.configService.getOptionalString('auth.webauthn.rpId');
    if (!rpId) {
      throw new Error('Passkey support is not configured');
    }

    return rpId;
  }

  private getAllowedOrigins(): string[] {
    const configuredOrigins = this.configService.getOptionalStringArray('auth.webauthn.origins') ?? [];
    const webOrigins = this.configService.getOptionalStringArray('auth.clients.web.allowedOrigins') ?? [];
    const androidOrigins = createAndroidWebAuthnOrigins(this.configService);
    const origins = [...new Set([...configuredOrigins, ...webOrigins, ...androidOrigins].filter(Boolean))];

    if (origins.length === 0) {
      throw new Error('Passkey support is not configured');
    }

    return origins;
  }

  private getUserVerification(): 'required' | 'preferred' | 'discouraged' {
    return this.configService.getOptional<'required' | 'preferred' | 'discouraged'>('auth.webauthn.userVerification') ?? 'preferred';
  }

  private getAttestationType(): 'direct' | 'enterprise' | 'none' {
    const attestation = this.configService.getOptional<'none' | 'indirect' | 'direct' | 'enterprise'>('auth.webauthn.attestation') ?? 'none';
    if (attestation === 'enterprise') {
      return 'enterprise';
    }

    if (attestation === 'direct') {
      return 'direct';
    }

    return 'none';
  }
}
