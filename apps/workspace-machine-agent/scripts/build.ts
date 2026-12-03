import { execFileSync } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);
const require = createRequire(import.meta.url);

// A source move must also remove the old executable and its tests from the new package.
await rm(dist, { recursive: true, force: true });
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc')], {
  cwd: fileURLToPath(root),
  stdio: 'inherit',
});

const { maintenanceModules, maintenanceModuleExport } = await import('../dist/maintenance/MachineMaintenanceCompatibility.js');
for (const [directory, names] of Object.entries(maintenanceModules)) {
  for (const name of names) {
    const path = new URL('maintenance/' + name + '.js', dist);
    await writeFile(path, maintenanceModuleExport(directory, name), { flag: 'wx' });
  }
}
