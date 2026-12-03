import { join } from 'node:path';
import { verifyReleaseTree } from '../../release/verifyMachineAgentRelease.js';
import { MachineNativeRecipientReader } from './MachineNativeRecipient.js';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import { MachineSuccessorAdmission } from './MachineSuccessorAdmission.js';
import { MachineSuccessorAuthority } from './MachineSuccessorAuthority.js';
import { MachineSuccessorAuthorizer } from './MachineSuccessorAuthorizer.js';
import { MachineSuccessorFiles } from './MachineSuccessorFiles.js';

/** Production entrypoint composition. Context comes only from actual native observations. */
export async function nativeSuccessorAdmission(): Promise<MachineSuccessorAdmission | undefined> {
  const storage = new MachineQuarantineStorage();
  try { await storage.read(join('/etc/gaia/workspace-machine-agent', 'successor-preparation.json')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
    throw error;
  }
  const reader = new MachineNativeRecipientReader(), authority = new MachineSuccessorAuthority(verifyReleaseTree);
  const files = new MachineSuccessorFiles(), issuer = new MachineSuccessorAuthorizer();

  return new MachineSuccessorAdmission({
    captureRecipient: () => reader.captureCurrent(),
    verifyAuthority: recipient => authority.verifyRecipient(recipient),
    latest: async recipient => {
      const { preparation, prepared } = await files.preparedForRecipient(recipient.installationId);
      return (await files.history(preparation, prepared)).at(-1);
    },
    assertLive: entry => issuer.assertLive(entry.intent.issuer, entry.intent.request),
    claim: recipient => files.claim(recipient),
  });
}
