import { createPublicKey, verify } from 'node:crypto';
import { injectable } from 'inversify';
import { machineProof } from '@gaia-framework/workspace-machine-protocol';
import type { MachineIdentityProof, MachineIdentityProofVerifier } from '../../../domain/ports/providers/machines/MachineIdentityProofVerifier.js';

@injectable()
export class Ed25519MachineProofVerifier implements MachineIdentityProofVerifier {
  verify(proof: MachineIdentityProof, signature: string, signingPublicKey = proof.publicKey): boolean {
    try {
      const key = Buffer.from(signingPublicKey, 'base64url');
      const bytes = Buffer.from(signature, 'base64url');
      if (key.length !== 32 || key.toString('base64url') !== signingPublicKey || bytes.length !== 64 || bytes.toString('base64url') !== signature) return false;
      return verify(null, machineProof(proof), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: signingPublicKey }, format: 'jwk' }), bytes);
    } catch { return false; }
  }
}
