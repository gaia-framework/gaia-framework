import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import type { HostedGuestIdentityVerifier } from '../../../domain/ports/providers/computers/HostedGuestIdentityVerifier.js';

export class AzureGuestIdentityVerifier implements HostedGuestIdentityVerifier {
  private readonly keys;

  constructor(private readonly tenant: string, private readonly audience: string) {
    this.keys = createRemoteJWKSet(new URL('https://login.microsoftonline.com/' + tenant + '/discovery/keys'));
  }

  async verify(token: string) {
    const { payload } = await jwtVerify(token, this.keys, { issuer: 'https://sts.windows.net/' + this.tenant + '/',
      audience: this.audience, algorithms: ['RS256'], requiredClaims: ['exp', 'nbf', 'oid', 'tid'] });
    if (payload.tid !== this.tenant || payload.scp !== undefined || (payload.idtyp !== undefined && payload.idtyp !== 'app')) {
      throw new Error('Expected a dedicated Azure VM identity');
    }
    // The repository matches this signed oid to the unique system-assigned principal read from the owned VM in ARM.
    return { principalId: z.string().check(z.uuid()).parse(payload.oid), vmResourceId: z.string().min(1).max(1024).optional().parse(payload.xms_mirid) };
  }
}
