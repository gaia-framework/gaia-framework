import { createHash, createPublicKey, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { DigestSchema, GenerationSchema } from '../bindings.js';
import { MachineChannelAssignmentSchema, MachineChannelAudienceSchema, MachineChannelConnectionFenceSchema, MachineChannelIdentitySchema,
  MachineChannelNonceSchema, MachineChannelPublicKeySchema, MachineChannelSignatureSchema } from './machineChannelFields.js';

export const MachineRenewalProofSchema = z.object({
  version: z.literal(3), purpose: z.literal('ordinary-renewal'), audience: MachineChannelAudienceSchema,
  nonce: MachineChannelNonceSchema, machineId: MachineChannelIdentitySchema, publicKey: MachineChannelPublicKeySchema,
  handoverId: MachineChannelIdentitySchema, assignment: MachineChannelAssignmentSchema, credentialEpoch: GenerationSchema,
  predecessor: MachineChannelConnectionFenceSchema, candidateConnectionId: MachineChannelIdentitySchema,
  predecessorCredentialHash: DigestSchema,
}).strict().superRefine((proof, context) => {
  if (proof.machineId !== proof.assignment.machineId || proof.predecessor.machineId !== proof.machineId
    || proof.predecessor.connectionId === proof.candidateConnectionId || !Number.isSafeInteger(proof.predecessor.generation + 1)) {
    context.addIssue({ code: 'custom', message: 'Renewal proof subject differs' });
  }
});
export type MachineRenewalProof = z.infer<typeof MachineRenewalProofSchema>;
export class MachineRenewalProofError extends Error {}

/** Dedicated fixed-field transcript. No v1 proof bytes or operation identities are rewritten. */
export function machineRenewalProof(input: unknown): Buffer {
  const value = parseProof(input), assignment = value.assignment, predecessor = value.predecessor;
  return Buffer.from(JSON.stringify({ version: 3, purpose: 'ordinary-renewal', audience: value.audience, nonce: value.nonce,
    machineId: value.machineId, publicKey: value.publicKey, handoverId: value.handoverId,
    assignment: { machineId: assignment.machineId, userId: assignment.userId, computerId: assignment.computerId,
      assignmentGeneration: assignment.assignmentGeneration }, credentialEpoch: value.credentialEpoch,
    predecessor: { machineId: predecessor.machineId, connectionId: predecessor.connectionId, generation: predecessor.generation },
    candidateConnectionId: value.candidateConnectionId, predecessorCredentialHash: value.predecessorCredentialHash }), 'utf8');
}

export function machineRenewalRequestDigest(input: MachineRenewalProof): string {
  return createHash('sha256').update(machineRenewalProof(input)).digest('hex');
}

/** The agent identity owner passes its private KeyObject without exporting private key bytes. */
export function signMachineRenewalProof(input: MachineRenewalProof, privateKey: KeyObject): string {
  try {
    const proof = parseProof(input);
    if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519'
      || createPublicKey(privateKey).export({ format: 'jwk' }).x !== proof.publicKey) throw new MachineRenewalProofError();
    return sign(null, machineRenewalProof(proof), privateKey).toString('base64url');
  } catch { throw new MachineRenewalProofError('Invalid machine renewal signing authority'); }
}

/** expected is independently built from the actual challenge, SQL subject/grant and accepting socket.
 * This is cryptographic verification only; the caller must still enforce DB-clock expiry/CAS under locks. */
export function verifyMachineRenewalProof(input: unknown, signature: unknown, expected: MachineRenewalProof): boolean {
  try {
    const signed = machineRenewalProof(input), actual = machineRenewalProof(expected);
    if (signed.length !== actual.length || !timingSafeEqual(signed, actual)) return false;
    const value = parseProof(expected), encoded = MachineChannelSignatureSchema.parse(signature), bytes = Buffer.from(encoded, 'base64url');
    if (bytes.length !== 64 || bytes.toString('base64url') !== encoded) return false;
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: value.publicKey }, format: 'jwk' });
    if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'jwk' }).x !== value.publicKey) return false;
    return verify(null, actual, key, bytes);
  } catch { return false; }
}

function parseProof(input: unknown): MachineRenewalProof {
  const parsed = MachineRenewalProofSchema.safeParse(input);
  if (!parsed.success) throw new MachineRenewalProofError('Invalid machine renewal proof');
  return parsed.data;
}
