import { readFile } from 'node:fs/promises';
import { MachineConnection } from '../transport/MachineConnection.js';
import { MachineIdentity } from '../identity/MachineIdentity.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { OperationJournal } from '../operations/OperationJournal.js';

if (process.env.GAIA_MACHINE_AUTHORITY_FIXTURE !== 'true') throw new Error('This isolated authority fixture is opt-in');
const inputDirectory = '/qualification-input';
const config = JSON.parse(await readFile(`${inputDirectory}/config.json`, 'utf8')) as { endpoint: string; ca: string; enrollmentToken: string };
const state = new ProtectedStateDirectory('/qualification-state');
const identity = await MachineIdentity.loadOrCreate(state);
const journal = new OperationJournal(state);
const connection = new MachineConnection({ endpoint: config.endpoint, ca: config.ca, identity, state,
  enrollmentToken: async () => config.enrollmentToken,
  capacity: async () => ({ availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false }),
  reconnectMinMs: 100, reconnectMaxMs: 500,
  onState: status => console.log(JSON.stringify({ kind: 'machine-fixture-state', status, machineId: identity.machineId })),
  operation: async (operation, assignment, authority) => {
    if (authority) await state.replace('fixture-authorities', `${operation.id}.json`, JSON.stringify({
      workspaceId: authority.workspaceId, generation: authority.generation, received: true,
    }));
    const result = await journal.run(operation, assignment, {
      async start() {
        await waitForFixtureDrainBarrier(operation.id);
        const name = `${operation.id}.effect.json`;
        const contents = await state.read('fixture-effects', name);
        const count = contents ? Number(JSON.parse(contents).count) : 0;
        await state.replace('fixture-effects', name, JSON.stringify({ count: count + 1 }));
        return 'outcome_unknown'; // This authority fixture never starts a real workspace.
      },
      async reconcile() { return 'outcome_unknown'; },
    });
    return { state: result.state, code: 'ok' };
  },
});
let lastCommand: string | undefined;
const poll = setInterval(() => {
  void (async () => {
    let command: { id: string; action: string };
    try { command = JSON.parse(await readFile(`${inputDirectory}/command.json`, 'utf8')); }
    catch { return; }
    if (lastCommand === command.id) return;
    lastCommand = command.id;
    if (command.action === 'rotate') await connection.requestKeyRotation();
    if (command.action === 'stop') stop();
  })().catch(() => console.log(JSON.stringify({ kind: 'machine-fixture-command-rejected' })));
}, 100);
let stopping: Promise<void> | undefined;
function stop() {
  if (stopping) return;
  clearInterval(poll);
  console.log(JSON.stringify({ kind: 'machine-fixture-drain-begin' }));
  stopping = connection.stopAndDrain().then(() => console.log(JSON.stringify({ kind: 'machine-fixture-drained' })));
  void stopping.catch(() => { console.error('Machine fixture drain failed'); process.exitCode = 1; });
}
process.once('SIGTERM', stop); process.once('SIGINT', stop);
await connection.start();

async function waitForFixtureDrainBarrier(operationId: string): Promise<void> {
  let selected: { id: string };
  try { selected = JSON.parse(await readFile(`${inputDirectory}/drain-operation.json`, 'utf8')); } catch { return; }
  if (selected.id !== operationId) return;
  await state.replace('fixture-drain', `${operationId}.json`, JSON.stringify({ accepted: true }));
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const released: { id: string } = JSON.parse(await readFile(`${inputDirectory}/drain-release.json`, 'utf8'));
      if (released.id === operationId) return;
    } catch { /* The separate qualification process has not released its barrier. */ }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Fixture drain barrier was not released');
}
