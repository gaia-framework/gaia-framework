import { generateKeyPairSync, sign } from 'node:crypto';
import type { ActionResponse } from '@gaia-framework/action-executor-core';
import type { CommandJournal } from './CommandJournal.js';

/** Private to one authenticated GUI runner connection. The workload never receives this signer. */
export class WheelJournalSigner {
  private readonly keys = generateKeyPairSync('ed25519');

  constructor(private readonly workspaceId: string, private readonly generation: number, private readonly connectionId: string) {}

  proof(response: ActionResponse, journal: Pick<CommandJournal, 'committedWheelHash'>) {
    if (!response.success) return undefined;
    if (response.action === 'command_status') {
      return { version: 1, connectionId: this.connectionId, publicKey: this.keys.publicKey.export({ format: 'jwk' }).x! };
    }
    if (response.action !== 'gui_scroll' || !/^[0-9a-f]{64}$/.test(response.id)) return undefined;
    const requestHash = journal.committedWheelHash(response);
    if (!requestHash) return undefined;
    // This version attests only to the complete fixed success response; all other results use the journal.
    const statement = [ 'gaia.wheel-journal.v1', this.workspaceId, this.generation, this.connectionId,
      response.id, requestHash, 'gui_scroll', true, 0 ];

    return { version: 1, connectionId: this.connectionId, requestHash,
      signature: sign(null, Buffer.from(JSON.stringify(statement)), this.keys.privateKey).toString('base64url') };
  }
}
