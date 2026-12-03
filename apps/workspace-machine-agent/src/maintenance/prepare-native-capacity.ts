import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { prepareMachineCapacityNativeInstallation } from './native-capacity/MachineCapacityNativeInstallation.js';

if (process.argv.length !== 2 || resolve(process.argv[1]) !== fileURLToPath(import.meta.url)) throw new Error('Native capacity preparation requires its sole fixed entry without arguments');
await prepareMachineCapacityNativeInstallation();
