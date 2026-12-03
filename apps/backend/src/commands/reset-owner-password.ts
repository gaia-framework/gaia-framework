import '../config/env.js';
import {
  collectOwnerCommandInput,
  ownerCommandErrorMessage,
  ownerCommandExitCode,
  parseOwnerCommandArguments,
} from './owner-command-input.js';

const CONFIRMATION = 'RESET_OWNER_PASSWORD';

try {
  const input = await collectOwnerCommandInput(
    parseOwnerCommandArguments(process.argv.slice(2), 'owner password reset'),
    {
      operationName: 'owner password reset',
      confirmationPhrase: CONFIRMATION,
      emailPrompt: 'Existing owner email: ',
      passwordPrompt: 'New owner password: ',
    },
  );
  const { resetGaiaOwnerPassword } = await import('@gaia-framework/backend-core');
  await resetGaiaOwnerPassword(input);
  console.info('Offline owner password reset completed. Restart GAIA, sign in, and review independent owner credentials.');
} catch (error) {
  console.error('Offline owner password reset failed.', ownerCommandErrorMessage(error));
  process.exitCode = ownerCommandExitCode(error);
}
