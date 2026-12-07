import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import { MAX_EVIDENCE_BYTES } from "../../domain/WatcherPolicy.js";

const compress = promisify(gzip);
const decompress = promisify(gunzip);
export const INLINE_EVIDENCE_BYTES = 64 * 1024;

/** Larger snapshots live only on their owning check and are never included in management queries. */
export interface StoredEvidence {
  candidate: string | null;
  candidateGzip: Buffer | null;
}

export async function storeEvidence(json: string | null): Promise<StoredEvidence> {
  if (json === null) return { candidate: null, candidateGzip: null };

  const size = Buffer.byteLength(json);
  if (size > MAX_EVIDENCE_BYTES) throw new RangeError("Watcher observation exceeds the evidence limit");

  if (size <= INLINE_EVIDENCE_BYTES) return { candidate: json, candidateGzip: null };

  return { candidate: null, candidateGzip: await compress(json, { level: 3 }) };
}

export async function readEvidence(row?: StoredEvidence): Promise<string | undefined> {
  if (!row) return undefined;
  if (row.candidate !== null) return row.candidate;

  if (row.candidateGzip === null) return undefined;

  const bytes = await decompress(row.candidateGzip, { maxOutputLength: MAX_EVIDENCE_BYTES });
  return bytes.toString("utf8");
}
