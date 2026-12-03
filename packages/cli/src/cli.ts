#!/usr/bin/env node
import 'reflect-metadata';
import { resolveCliProfileArgument, sanitizeCliError } from '@gaia-framework/cli-core';

void (async () => {
  try {
    const profile = resolveCliProfileArgument(process.argv.slice(2));
    if (profile) process.env.GAIA_PROFILE = profile;
    await import('./config/config.js');
    const [{ container }, { default: TYPES }, { CliClient }] = await Promise.all([
      import('./di/inversify.config.js'),
      import('./di/types.js'),
      import('./cli/CliClient.js'),
    ]);
    const cli = container.get(TYPES.CliClient) as InstanceType<typeof CliClient>;
    await cli.run(process.argv);
  } catch (err) {
    process.stderr.write(`${sanitizeCliError(err)}\n`);
    process.exitCode = 1;
  }
})();
