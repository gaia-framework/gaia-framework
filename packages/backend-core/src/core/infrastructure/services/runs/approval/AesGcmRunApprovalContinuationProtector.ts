import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import type { RunApprovalJsonValue } from "../../../../domain/models/runs/RunApproval.js";
import type {
  ProtectRunApprovalContinuationInput,
  RunApprovalContinuationProtector,
  UnprotectRunApprovalContinuationInput,
} from "../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js";
import CoreTypes from "../../../di/types.js";

const ENVELOPE_KIND = "protected_provider_continuation";
const LEGACY_ENVELOPE_VERSION = 1;
const CURRENT_ENVELOPE_VERSION = 2;
const TRANSPORT_ENVELOPE_VERSION = 3;
const ALGORITHM = "aes-256-gcm";

interface ProtectedContinuationEnvelope {
  kind: typeof ENVELOPE_KIND;
  version: typeof LEGACY_ENVELOPE_VERSION | typeof CURRENT_ENVELOPE_VERSION | typeof TRANSPORT_ENVELOPE_VERSION;
  algorithm: typeof ALGORITHM;
  iv: string;
  ciphertext: string;
  authenticationTag: string;
}

@injectable()
export class AesGcmRunApprovalContinuationProtector implements RunApprovalContinuationProtector {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  protect(input: ProtectRunApprovalContinuationInput): RunApprovalJsonValue[] {
    let version: ProtectedContinuationEnvelope['version'] = LEGACY_ENVELOPE_VERSION;
    if ('transportIdentity' in input.binding) version = TRANSPORT_ENVELOPE_VERSION;
    else if ('codecVersion' in input.binding) version = CURRENT_ENVELOPE_VERSION;
    const key = this.getKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    cipher.setAAD(this.buildAuthenticatedMetadata(input, version));
    const plaintext = Buffer.from(JSON.stringify(input.continuationDelta), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope: ProtectedContinuationEnvelope = {
      kind: ENVELOPE_KIND,
      version,
      algorithm: ALGORITHM,
      iv: iv.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      authenticationTag: cipher.getAuthTag().toString("base64url"),
    };
    return [envelope as unknown as RunApprovalJsonValue];
  }

  unprotect(input: UnprotectRunApprovalContinuationInput): RunApprovalJsonValue[] {
    const envelope = this.parseEnvelope(input.checkpoint.continuationDelta);
    if ('transportIdentity' in input.binding && envelope.version !== TRANSPORT_ENVELOPE_VERSION) {
      throw new TypeError('Protected approval continuation could not be verified.');
    }
    try {
      const decipher = createDecipheriv(
        ALGORITHM,
        this.getKey(),
        Buffer.from(envelope.iv, "base64url"),
        { authTagLength: 16 },
      );
      decipher.setAAD(this.buildAuthenticatedMetadata({
        checkpointId: input.checkpoint.id,
        runId: input.checkpoint.runId,
        provider: input.checkpoint.provider,
        binding: input.binding,
      }, envelope.version));
      decipher.setAuthTag(Buffer.from(envelope.authenticationTag, "base64url"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
      const decoded: unknown = JSON.parse(plaintext);
      if (!Array.isArray(decoded)) {
        throw new TypeError("invalid protected continuation payload");
      }
      return decoded as RunApprovalJsonValue[];
    } catch {
      throw new TypeError("Protected approval continuation could not be verified.");
    }
  }

  private getKey(): Buffer {
    const value = this.configService.getOptionalString(
      "toolApprovals.providerContinuationEncryptionKey",
    ) ?? "";
    if (!/^[a-fA-F0-9]{64}$/.test(value)) {
      throw new TypeError("Protected approval continuation is unavailable.");
    }
    return Buffer.from(value, "hex");
  }

  private buildAuthenticatedMetadata(input: {
    checkpointId: string;
    runId: string;
    provider: string;
    binding: ProtectRunApprovalContinuationInput["binding"];
  }, version: ProtectedContinuationEnvelope["version"]): Buffer {
    if (version === TRANSPORT_ENVELOPE_VERSION && (!('transportIdentity' in input.binding)
      || !/^[a-f0-9]{64}$/.test(input.binding.transportIdentity))) {
      throw new TypeError('Protected approval continuation could not be verified.');
    }
    const metadata = version === LEGACY_ENVELOPE_VERSION
      ? {
          version,
          checkpointId: input.checkpointId,
          runId: input.runId,
          provider: input.provider,
          transport: "transport" in input.binding ? input.binding.transport : "",
          model: input.binding.model,
        }
      : {
          version,
          checkpointId: input.checkpointId,
          runId: input.runId,
          provider: input.provider,
          model: input.binding.model,
          codecVersion: "codecVersion" in input.binding ? input.binding.codecVersion : 0,
          ...(version === TRANSPORT_ENVELOPE_VERSION && 'transportIdentity' in input.binding
            ? { transportIdentity: input.binding.transportIdentity } : {}),
        };
    return Buffer.from(JSON.stringify(metadata), "utf8");
  }

  private parseEnvelope(values: readonly RunApprovalJsonValue[]): ProtectedContinuationEnvelope {
    if (values.length !== 1) {
      throw new TypeError("Protected approval continuation is invalid.");
    }
    const value = values[0];
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("Protected approval continuation is invalid.");
    }
    const envelope = value as Record<string, RunApprovalJsonValue>;
    if (
      envelope.kind !== ENVELOPE_KIND
      || (envelope.version !== LEGACY_ENVELOPE_VERSION
        && envelope.version !== CURRENT_ENVELOPE_VERSION && envelope.version !== TRANSPORT_ENVELOPE_VERSION)
      || envelope.algorithm !== ALGORITHM
      || typeof envelope.iv !== "string"
      || typeof envelope.ciphertext !== "string"
      || typeof envelope.authenticationTag !== "string"
    ) {
      throw new TypeError("Protected approval continuation is invalid.");
    }
    return envelope as unknown as ProtectedContinuationEnvelope;
  }
}
