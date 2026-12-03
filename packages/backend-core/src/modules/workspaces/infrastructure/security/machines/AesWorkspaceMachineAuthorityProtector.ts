import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  ActiveCapacityEnsureOperationSchema, CapacityEnsureOperationSchema, MachineOperationSchema, operationDigest, WorkspaceConnectionAuthoritySchema,
  type ActiveCapacityEnsureOperation, type CapacityEnsureOperation, type MachineOperation, type WorkspaceConnectionAuthority
} from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceMachineAuthorityProtector } from '../../../domain/ports/providers/machines/WorkspaceMachineAuthorityProtector.js';
import type { WorkspaceMachineCapacityAuthorityProtector, WorkspaceMachineActiveCapacityAuthorityProtector } from '../../../domain/ports/providers/machines/WorkspaceMachineCapacityAuthorityProtector.js';

/** AAD binds encrypted private callback credentials to the complete persisted operation authority. */
export class AesWorkspaceMachineAuthorityProtector implements WorkspaceMachineAuthorityProtector, WorkspaceMachineCapacityAuthorityProtector, WorkspaceMachineActiveCapacityAuthorityProtector {
  readonly #key: Buffer;

  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw new Error('Machine authority requires a dedicated 256-bit key');
    this.#key = Buffer.from(key);
  }

  seal(input: WorkspaceConnectionAuthority, operation: MachineOperation): string {
    try {
      const authority = this.validate(input, operation), iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
      cipher.setAAD(this.additionalData(operation));
      const bytes = Buffer.from(JSON.stringify(authority));
      try {
        const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
        return ['gcm1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
      } finally { bytes.fill(0); }
    } catch { throw new Error('Machine workspace authority could not be protected'); }
  }

  open(value: string, operation: MachineOperation): WorkspaceConnectionAuthority {
    try {
      if (value.length > 90_000) throw new Error('Invalid protected machine authority');
      const parts = value.split('.');
      if (parts.length !== 4 || parts[0] !== 'gcm1') throw new Error('Invalid protected machine authority');
      const iv = decode(parts[1]), tag = decode(parts[2]), ciphertext = decode(parts[3]);
      if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid protected machine authority');
      const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
      decipher.setAAD(this.additionalData(operation));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      try { return this.validate(JSON.parse(plaintext.toString('utf8')) as unknown, operation); }
      finally { plaintext.fill(0); }
    } catch { throw new Error('Protected machine workspace authority is unavailable'); }
  }

  /** Crypto only: this does not accept an intent, reserve capacity or authorize dispatch. */
  sealCapacityEnsure(input: WorkspaceConnectionAuthority, request: CapacityEnsureOperation): string {
    try {
      const operation = CapacityEnsureOperationSchema.parse(request);
      const authority = this.validateCapacityAuthority(input, operation), iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
      cipher.setAAD(this.capacityAdditionalData(operation));
      const bytes = Buffer.from(JSON.stringify(authority));
      try {
        const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
        const envelope = ['gcm2', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
        if (envelope.length > 90_000) throw new Error('Invalid protected capacity authority');
        return envelope;
      } finally { bytes.fill(0); }
    } catch { throw new Error('Capacity machine workspace authority could not be protected'); }
  }

  openCapacityEnsure(value: string, request: CapacityEnsureOperation): WorkspaceConnectionAuthority {
    try {
      const operation = CapacityEnsureOperationSchema.parse(request);
      if (value.length > 90_000) throw new Error('Invalid protected capacity authority');
      const parts = value.split('.');
      if (parts.length !== 4 || parts[0] !== 'gcm2') throw new Error('Invalid protected capacity authority');
      const iv = decode(parts[1]), tag = decode(parts[2]), ciphertext = decode(parts[3]);
      if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid protected capacity authority');
      const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
      decipher.setAAD(this.capacityAdditionalData(operation));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      try { return this.validateCapacityAuthority(JSON.parse(plaintext.toString('utf8')) as unknown, operation); }
      finally { plaintext.fill(0); }
    } catch { throw new Error('Protected capacity machine workspace authority is unavailable'); }
  }

  /** Active-v3 crypto only; native/SQL acceptance is independently owned. Old gcm1/gcm2 remain distinct. */
  sealActiveCapacityEnsure(input: WorkspaceConnectionAuthority, request: ActiveCapacityEnsureOperation): string {
    try {
      const operation = ActiveCapacityEnsureOperationSchema.parse(request);
      const authority = this.validateActiveCapacityAuthority(input, operation), iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
      cipher.setAAD(this.activeCapacityAdditionalData(operation));
      const bytes = Buffer.from(JSON.stringify(authority));
      try {
        const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
        const envelope = ['gcm3', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
        if (envelope.length > 90_000) throw new Error('Invalid protected active capacity authority');
        return envelope;
      } finally { bytes.fill(0); }
    } catch { throw new Error('Active capacity machine workspace authority could not be protected'); }
  }

  openActiveCapacityEnsure(value: string, request: ActiveCapacityEnsureOperation): WorkspaceConnectionAuthority {
    try {
      const operation = ActiveCapacityEnsureOperationSchema.parse(request);
      if (value.length > 90_000) throw new Error('Invalid protected active capacity authority');
      const parts = value.split('.');
      if (parts.length !== 4 || parts[0] !== 'gcm3') throw new Error('Invalid protected active capacity authority');
      const iv = decode(parts[1]), tag = decode(parts[2]), ciphertext = decode(parts[3]);
      if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid protected active capacity authority');
      const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
      decipher.setAAD(this.activeCapacityAdditionalData(operation));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      try { return this.validateActiveCapacityAuthority(JSON.parse(plaintext.toString('utf8')) as unknown, operation); }
      finally { plaintext.fill(0); }
    } catch { throw new Error('Protected active capacity machine workspace authority is unavailable'); }
  }

  private validateActiveCapacityAuthority(value: unknown, operation: ActiveCapacityEnsureOperation): WorkspaceConnectionAuthority {
    const authority = WorkspaceConnectionAuthoritySchema.parse(value);
    if (authority.workspaceId !== operation.binding.workspaceId || authority.generation !== operation.binding.workspaceGeneration) {
      throw new Error('Invalid protected active capacity authority');
    }
    return authority;
  }

  private activeCapacityAdditionalData(operation: ActiveCapacityEnsureOperation): Buffer {
    return Buffer.from(JSON.stringify(['gaia-machine-supervisor-authority/v3-active-capacity-ensure', operation]));
  }

  private validateCapacityAuthority(value: unknown, operation: CapacityEnsureOperation): WorkspaceConnectionAuthority {
    const authority = WorkspaceConnectionAuthoritySchema.parse(value);
    if (authority.workspaceId !== operation.binding.workspaceId || authority.generation !== operation.binding.workspaceGeneration) {
      throw new Error('Invalid protected capacity authority');
    }
    return authority;
  }

  private capacityAdditionalData(operation: CapacityEnsureOperation): Buffer {
    // Zod's strict parsed object fixes field order and validates both full request and spec digests.
    return Buffer.from(JSON.stringify(['gaia-machine-supervisor-authority/v2-capacity-ensure', operation]));
  }

  private validate(value: unknown, operation: MachineOperation): WorkspaceConnectionAuthority {
    const authority = WorkspaceConnectionAuthoritySchema.parse(value);
    if (operation.kind !== 'workspace.ensure' || authority.workspaceId !== operation.binding.workspaceId
      || authority.generation !== operation.binding.workspaceGeneration) throw new Error('Invalid protected machine authority');
    return authority;
  }

  private additionalData(input: MachineOperation): Buffer {
    const operation = MachineOperationSchema.parse(input), { requestDigest, ...request } = operation;
    if (operationDigest(request) !== requestDigest) throw new Error('Invalid protected machine authority');
    const binding = operation.binding;
    return Buffer.from(JSON.stringify(['gaia-machine-supervisor-authority/v1', operation.id, requestDigest,
      binding.machineId, binding.computerId, binding.userId, binding.assignmentGeneration, binding.workspaceId, binding.workspaceGeneration]));
  }
}

function decode(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid protected machine authority');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw new Error('Invalid protected machine authority');
  return bytes;
}
