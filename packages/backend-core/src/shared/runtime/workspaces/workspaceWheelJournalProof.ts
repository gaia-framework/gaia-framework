import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { WorkspaceCommandResponse } from '../../utils/workspaceCommandResult.js';

type Dictionary = Record<string, unknown>;
function record(value: unknown): value is Dictionary {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fields(value: Dictionary, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export interface WheelJournalVerifier { readonly connectionId: string; readonly key: KeyObject }

/** Top-level supervisor metadata is outside the workload action response schema. A raw
 * action payload cannot register a signing key or masquerade as the protected envelope. */
export function protectedWheelReply(message: Dictionary, privateConnectionId?: string): unknown {
  const payload = message.payload;
  if (message.action !== 'gui_scroll' && message.action !== 'command_status') return payload;
  const proof = message.wheelJournal;
  const trusted = privateConnectionId && record(proof) && proof.version === 1
    && proof.connectionId === privateConnectionId && message.success === true ? proof : undefined;
  if (!record(payload)) return payload;
  if (message.action === 'command_status') {
    if (trusted && fields(trusted, ['version', 'connectionId', 'publicKey'])) return { ...payload, wheelJournalVerifier: trusted };
    if (Object.hasOwn(payload, 'wheelJournalVerifier')) {
      const { wheelJournalVerifier: _untrustedKey, ...state } = payload;
      return state;
    }
    return payload;
  }
  if (trusted && fields(payload, ['exitCode']) && payload.exitCode === 0
    && fields(trusted, ['version', 'connectionId', 'requestHash', 'signature'])) return { wheelJournalReceipt: trusted };
  if (Object.hasOwn(payload, 'wheelJournalReceipt')) return undefined;

  return payload;
}

export function wheelJournalVerifier(value: unknown): WheelJournalVerifier | undefined {
  if (!record(value) || !fields(value, ['version', 'connectionId', 'publicKey']) || value.version !== 1
    || typeof value.connectionId !== 'string' || !value.connectionId || value.connectionId.length > 256
    || typeof value.publicKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.publicKey)) return undefined;
  try {
    return { connectionId: value.connectionId,
      key: createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: value.publicKey } }) };
  } catch { return undefined; }
}

export function verifiedWheelResponse(delivery: unknown, verifier: WheelJournalVerifier,
  binding: { workspaceId: string; generation: number }, input: { commandId: string; requestHash: string; action: string }): WorkspaceCommandResponse | undefined {
  if (input.action !== 'gui_scroll' || !record(delivery) || !fields(delivery, ['wheelJournalReceipt'])) return undefined;
  const proof = delivery.wheelJournalReceipt;
  if (!record(proof) || !fields(proof, ['version', 'connectionId', 'requestHash', 'signature']) || proof.version !== 1
    || proof.connectionId !== verifier.connectionId || proof.requestHash !== input.requestHash
    || typeof proof.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(proof.signature)) return undefined;
  const statement = [ 'gaia.wheel-journal.v1', binding.workspaceId, binding.generation, verifier.connectionId,
    input.commandId, input.requestHash, 'gui_scroll', true, 0 ];
  if (!verify(null, Buffer.from(JSON.stringify(statement)), verifier.key, Buffer.from(proof.signature, 'base64url'))) return undefined;

  return { id: input.commandId, action: 'gui_scroll', success: true, payload: { exitCode: 0 } };
}
