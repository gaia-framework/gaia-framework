import { exec } from 'node:child_process';
import util from 'node:util';

const execAsync = util.promisify(exec);

let dockerAvailableCache: boolean | null = null;

export async function isDockerAvailable(): Promise<boolean> {
  if (dockerAvailableCache !== null) {
    return dockerAvailableCache;
  }
  try {
    await execAsync('docker info', { timeout: 5000 });
    dockerAvailableCache = true;
    return true;
  } catch {
    dockerAvailableCache = false;
    return false;
  }
}