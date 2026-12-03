import { recoverInitialNativeArm } from './native-capacity/MachineInitialArmRecovery.js';

if (process.argv.length !== 4) throw new Error('Initial native arm recovery requires installation and backend recovery UUIDs');
try {
  await recoverInitialNativeArm(process.argv[2], process.argv[3]);
  console.log(JSON.stringify({ kind: 'machine-initial-native-arm-correction-completed', installationId: process.argv[2], recoveryId: process.argv[3], started: false }));
} catch {
  console.error(JSON.stringify({ kind: 'machine-initial-native-arm-correction-incomplete' }));
  process.exitCode = 78;
}
