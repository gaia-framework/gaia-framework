import { readFile } from 'node:fs/promises';
import type { TemporalProfile } from '../runtime/WorkflowProfiles.js';

export async function connectionOptions(profile: TemporalProfile) {
  const cert = profile.certificateFile;
  const key = profile.privateKeyFile;
  const tls =
    cert && key
      ? {
          clientCertPair: { crt: await readFile(cert), key: await readFile(key) },
        }
      : profile.tls;
  return {
    address: profile.address,
    tls,
    apiKey: profile.apiKey,
    metadata: { 'temporal-namespace': profile.namespace },
  };
}
