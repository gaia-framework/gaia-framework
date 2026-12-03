import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { machineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import { MachineSuccessorAuthorizer } from './MachineSuccessorAuthorizer.js';
import { readSuccessorHistory, assertRecipientBinding, type SuccessorHistoryEntry } from './MachineSuccessorHistory.js';
import { parseSuccessorPreparation, parseSuccessorPrepared, parseSuccessorHandoff } from './MachineSuccessorRecords.js';
import { successorUnavailable, type NativeSuccessorRecipient, type SuccessorHandoffIntent, type SuccessorHandoffRequest,
  type SuccessorPreparationIntent, type SuccessorPreparationReceipt, type SuccessorFileIdentity } from './MachineSuccessorIntent.js';
import type { SuccessorLedger } from './MachineSuccessorCoordinator.js';

const WRITABLE_INPUT = '/etc/gaia/workspace-machine-agent';
type SuccessorDirectoryReader = (path: string) => Promise<SuccessorFileIdentity>;

/** Only UUID-derived immutable private records. Failures retain every old and new file. */
export class MachineSuccessorFiles implements SuccessorLedger {
  private readonly files = new MachineQuarantineStorage();

  constructor(private readonly issuer = new MachineSuccessorAuthorizer(),
    private readonly directoryIdentity: SuccessorDirectoryReader = privateDirectoryIdentity) {}

  async prepare(intent: SuccessorPreparationIntent): Promise<void> {
    parseSuccessorPreparation(JSON.stringify(intent));
    const input = machineServiceInstance(intent.request.predecessorId).input;
    await this.files.absent(join(input, 'successor-preparation.json'));
    await this.files.absent(machineServiceInstance(intent.successorId).root);
    await this.issuer.assertLive(intent.issuer, intent.request);
    await this.files.write(join(input, 'successor-preparation.json'), intent);
    await this.files.createDirectory(join(input, 'successor-history'));
  }

  async prepared(intent: SuccessorPreparationIntent, receipt: SuccessorPreparationReceipt): Promise<void> {
    await this.assertPreparation(intent);
    parseSuccessorPrepared(JSON.stringify(receipt));
    await this.assertInput(receipt);
    if (receipt.preparationSha256 !== digest(JSON.stringify(intent) + '\n')) successorUnavailable();
    await this.issuer.assertLive(intent.issuer, intent.request);
    const input = machineServiceInstance(intent.successorId).input;
    if (await this.files.read(join(input, 'successor-preparation.json')) !== JSON.stringify(intent) + '\n') successorUnavailable();
    await this.files.createDirectory(join(input, 'successor-history'));
    await this.files.write(join(input, 'successor-prepared.json'), receipt);
    await this.files.write(join(machineServiceInstance(intent.request.predecessorId).input,
      'successor-history', intent.operationId + '.prepared.json'), receipt);
  }

  async readPrepared(request: SuccessorHandoffRequest): Promise<{ preparation: SuccessorPreparationIntent; prepared: SuccessorPreparationReceipt }> {
    const input = machineServiceInstance(request.successorId).input;
    const raw = await this.files.read(join(input, 'successor-preparation.json'));
    if (digest(raw) !== request.preparationSha256) successorUnavailable();
    const preparation = parseSuccessorPreparation(raw), prepared = parseSuccessorPrepared(await this.files.read(join(input, 'successor-prepared.json')));
    if (preparation.successorId !== request.successorId || prepared.successorId !== request.successorId
      || prepared.preparationSha256 !== request.preparationSha256) successorUnavailable();
    await this.assertPreparation(preparation);
    await this.assertInput(prepared);
    const retained = await this.files.read(join(machineServiceInstance(preparation.request.predecessorId).input,
      'successor-history', preparation.operationId + '.prepared.json'));
    if (retained !== JSON.stringify(prepared) + '\n') successorUnavailable();

    return { preparation, prepared };
  }

  async authorize(intent: SuccessorHandoffIntent): Promise<void> {
    parseSuccessorHandoff(JSON.stringify(intent));
    const { preparation, prepared } = await this.readPrepared(intent.request);
    const history = await this.history(preparation, prepared), last = history.at(-1);
    if (last && !last.completion) successorUnavailable();
    if ((last?.completionSha256 ?? null) !== intent.request.previousCompletionSha256) successorUnavailable();
    await this.issuer.assertLive(intent.issuer, intent.request);
    await this.writePhase(intent, 'intent', intent);
  }

  async ticket(intent: SuccessorHandoffIntent): Promise<void> {
    const latest = await this.latest(intent);
    if (latest.ticket) successorUnavailable();
    await this.issuer.assertLive(intent.issuer, intent.request);
    await this.writePhase(intent, 'start', { version: 1, kind: 'machine-successor-start',
      operationId: intent.operationId, intentSha256: latest.intentSha256, issuer: intent.issuer });
  }

  async claim(recipient: NativeSuccessorRecipient): Promise<void> {
    const { preparation, prepared } = await this.preparedForRecipient(recipient.installationId);
    const latest = (await this.history(preparation, prepared)).at(-1);
    if (!latest?.ticket || latest.claim || latest.completion) successorUnavailable();
    assertRecipientBinding(recipient, latest.intent);
    await this.issuer.assertLive(latest.intent.issuer, latest.intent.request);
    await this.writePhase(latest.intent, 'claim', { version: 1, kind: 'machine-successor-claim',
      operationId: latest.intent.operationId, ticketSha256: latest.ticketSha256, recipient });
    await this.issuer.assertLive(latest.intent.issuer, latest.intent.request);
  }

  async assertClaim(intent: SuccessorHandoffIntent, recipient: NativeSuccessorRecipient): Promise<void> {
    const latest = await this.latest(intent);
    if (!latest.claim || JSON.stringify(latest.claim.recipient) !== JSON.stringify(recipient)) successorUnavailable();
    if (!latest.completion) await this.issuer.assertLive(intent.issuer, intent.request);
  }

  async complete(intent: SuccessorHandoffIntent, recipient: NativeSuccessorRecipient): Promise<string> {
    await this.assertClaim(intent, recipient);
    const latest = await this.latest(intent);
    if (latest.completion) successorUnavailable();
    await this.issuer.assertLive(intent.issuer, intent.request);
    return digest(await this.writePhase(intent, 'completed', { version: 1, kind: 'machine-successor-completed',
      operationId: intent.operationId, intentSha256: latest.intentSha256, claimSha256: latest.claimSha256,
      previousCompletionSha256: intent.request.previousCompletionSha256, recipient }));
  }

  async preparedForRecipient(installationId: string): Promise<{ preparation: SuccessorPreparationIntent; prepared: SuccessorPreparationReceipt }> {
    const bytes = await this.files.read(join(machineServiceInstance(installationId).input, 'successor-preparation.json'));
    return this.readPrepared({ action: 'activate', successorId: installationId, preparationSha256: digest(bytes), previousCompletionSha256: null });
  }

  async history(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt): Promise<SuccessorHistoryEntry[]> {
    const root = join(machineServiceInstance(preparation.successorId).input, 'successor-history');
    await this.files.directory(root);
    const names = await readdir(root);
    if (names.length > 4096) successorUnavailable();
    const files = new Map<string, string>();
    for (const name of names) {
      // Validate names before constructing any path; the pure history reader validates phase/UUID semantics too.
      if (!/^[a-f0-9-]{36}\.(intent|start|claim|completed)\.json$/.test(name)) successorUnavailable();
      files.set(name, await this.files.read(join(root, name)));
    }

    return readSuccessorHistory(files, preparation, prepared);
  }

  private async latest(intent: SuccessorHandoffIntent): Promise<SuccessorHistoryEntry> {
    const { preparation, prepared } = await this.readPrepared(intent.request);
    const latest = (await this.history(preparation, prepared)).at(-1);
    if (!latest || JSON.stringify(latest.intent) !== JSON.stringify(intent)) successorUnavailable();
    return latest;
  }

  private async assertPreparation(intent: SuccessorPreparationIntent): Promise<void> {
    const bytes = await this.files.read(join(machineServiceInstance(intent.request.predecessorId).input, 'successor-preparation.json'));
    if (bytes !== JSON.stringify(intent) + '\n') successorUnavailable();
  }

  private async assertInput(prepared: SuccessorPreparationReceipt): Promise<void> {
    const input = machineServiceInstance(prepared.successorId).input;
    await this.files.directory(input);
    const info = await lstat(input, { bigint: true });
    if (String(info.dev) !== prepared.successorInput.device || String(info.ino) !== prepared.successorInput.inode) successorUnavailable();
  }

  private async writePhase(intent: SuccessorHandoffIntent, phase: 'intent' | 'start' | 'claim' | 'completed', value: object): Promise<string> {
    parseSuccessorHandoff(JSON.stringify(intent));
    const root = await this.assertWritableAlias(intent.prepared);
    const bytes = await this.files.write(join(root, intent.operationId + '.' + phase + '.json'), value);
    await this.assertWritableAlias(intent.prepared);
    return bytes;
  }

  private async assertWritableAlias(prepared: SuccessorPreparationReceipt): Promise<string> {
    parseSuccessorPrepared(JSON.stringify(prepared));
    const host = machineServiceInstance(prepared.successorId).input;
    const input = await this.directoryIdentity(host), alias = await this.directoryIdentity(WRITABLE_INPUT);
    if (!sameDirectory(input, prepared.successorInput) || !sameDirectory(alias, input)) successorUnavailable();
    const hostHistory = await this.directoryIdentity(join(host, 'successor-history'));
    const root = join(WRITABLE_INPUT, 'successor-history'), aliasHistory = await this.directoryIdentity(root);
    if (!sameDirectory(hostHistory, aliasHistory)) successorUnavailable();

    return root;
  }
}

/** Each observation validates a private nonsymlink directory and all parents before reading its kernel identity. */
async function privateDirectoryIdentity(path: string): Promise<SuccessorFileIdentity> {
  await new MachineQuarantineStorage().directory(path);
  const info = await lstat(path, { bigint: true });
  return { device: String(info.dev), inode: String(info.ino) };
}

function sameDirectory(one: SuccessorFileIdentity, two: SuccessorFileIdentity): boolean {
  return one.device === two.device && one.inode === two.inode;
}
