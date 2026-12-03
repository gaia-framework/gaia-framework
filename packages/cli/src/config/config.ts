import { join } from 'node:path';
import { existsSync } from 'node:fs';
import * as dotenv from 'dotenv';
import { CliProfileStore, resolveCliDirectory } from '@gaia-framework/cli-core';

const defaultEnvPath = join(resolveCliDirectory('cli'), '.gaiaframework.env');
const normalEnvPath = join(process.cwd(), '.env');

let envFilePath: string = '';
if (existsSync(normalEnvPath)) {
  envFilePath = normalEnvPath;
} else if (existsSync(defaultEnvPath)) {
  envFilePath = defaultEnvPath;
}

dotenv.config(envFilePath ? { path: envFilePath, quiet: true } : { quiet: true });
const profile = await new CliProfileStore('cli').resolve();

export const config = {
  apiBaseUrl: profile.apiUrl,
  profileName: profile.name,
};
