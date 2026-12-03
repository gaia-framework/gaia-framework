export interface MachineIdentityProof {
  purpose: 'enroll' | 'authenticate' | 'rotate';
  audience: string;
  nonce: string;
  machineId: string;
  publicKey: string;
  enrollmentTokenHash?: string;
  newPublicKey?: string;
}

export interface MachineIdentityProofVerifier {
  verify(proof: MachineIdentityProof, signature: string, signingPublicKey?: string): boolean;
}
