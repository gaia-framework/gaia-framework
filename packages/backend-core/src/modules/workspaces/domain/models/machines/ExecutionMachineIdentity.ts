export interface ExecutionMachineIdentity {
  id: string;
  userId: string;
  computerId: string;
  assignmentGeneration: number;
  credentialEpoch: number;
  publicKey: string;
  architecture: 'linux/amd64' | 'linux/arm64';
  agentVersion: string;
  status: 'enrolled' | 'revoked';
  createdAt: Date;
  revokedAt?: Date;
}

export interface MachineEnrollment {
  id: string;
  userId: string;
  computerId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
  operatorUserId: string;
  expectedArchitecture?: ExecutionMachineIdentity['architecture'];
}

export interface MachineChallenge {
  nonce: string;
  audience: string;
  expiresAt: Date;
}

export interface MachineCredentialGrant {
  machine: ExecutionMachineIdentity;
  credential: string;
  expiresAt: Date;
}
