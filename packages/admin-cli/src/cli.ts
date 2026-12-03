#!/usr/bin/env node
import { sanitizeCliError } from '@gaia-framework/cli-core';
import { createAdminProgram } from './AdminCliApplication.js';

try {
  await createAdminProgram().parseAsync(process.argv);
} catch (error) {
  process.stderr.write(`${sanitizeCliError(error)}\n`);
  process.exitCode = 1;
}
