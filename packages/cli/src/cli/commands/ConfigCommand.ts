import { Command } from 'commander';
import { injectable } from 'inversify';
import { CliProfileStore } from '@gaia-framework/cli-core';
import { loginWithApiKey } from '../../services/AuthStore.js';

@injectable()
export class ConfigCommand {
  register(command: Command): void {
    const profiles = new CliProfileStore('cli');
    const config = command.command('config').description('Manage GAIA CLI profiles');

    config.command('set')
      .description('Set the API root for a GAIA CLI profile')
      .option('--api-url <url>', 'Complete GAIA API root, for example http://localhost:3001/api/v1')
      .option('-b, --api-base-url <url>', 'Compatibility alias for --api-url')
      .option('-k, --api-key <key>', 'Store a personal API key for this profile')
      .option('--default', 'Make this the default profile')
      .action(async (options, action) => {
        const profileName = action.optsWithGlobals().profile ?? 'default';
        const current = await profiles.resolve(profileName);
        const apiUrl = options.apiUrl ?? options.apiBaseUrl ?? current.apiUrl;
        await profiles.set({ name: profileName, apiUrl }, Boolean(options.default));
        if (options.apiKey) await loginWithApiKey(options.apiKey, profileName);
        console.log(`Saved GAIA CLI profile ${profileName}.`);
      });

    config.command('get')
      .description('Show the active GAIA CLI profile')
      .action(async (_options, action) => {
        const profile = await profiles.resolve(action.optsWithGlobals().profile);
        console.log(JSON.stringify(profile, null, 2));
      });

    config.command('list')
      .description('List configured GAIA CLI profiles')
      .action(async () => console.log(JSON.stringify(await profiles.list(), null, 2)));
  }
}
