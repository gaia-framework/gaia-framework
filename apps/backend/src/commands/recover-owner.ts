import '../config/env.js';
import {
  collectOwnerCommandInput,
  ownerCommandErrorMessage,
  ownerCommandExitCode,
  parseOwnerCommandArguments,
} from './owner-command-input.js';

const CONFIRMATION = 'RECOVER_OWNER_AUTHORITY';

try {
  const input = await collectOwnerCommandInput(
    parseOwnerCommandArguments(process.argv.slice(2), 'owner recovery'),
    {
      operationName: 'owner recovery',
      confirmationPhrase: CONFIRMATION,
      emailPrompt: 'New owner email: ',
      passwordPrompt: 'New owner password: ',
    },
  );
  const { recoverGaiaOwner } = await import('@gaia-framework/backend-core');
  await recoverGaiaOwner(input);
  console.info('Offline owner recovery completed. Remove transient recovery inputs before restarting APIs.');
} catch (error) {
  console.error('Offline owner recovery failed.', ownerCommandErrorMessage(error));
  process.exitCode = ownerCommandExitCode(error);
}
