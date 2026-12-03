import '../config/env.js';

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  resolveFcmPreflightHealthPort,
  shouldServeFcmPreflightHealth,
  startFcmPreflightHealthServer,
} from './fcm-preflight-health-server.js';

const serveHealth = shouldServeFcmPreflightHealth(process.argv.slice(2));

if (serveHealth) {
  const healthServer = await startFcmPreflightHealthServer(resolveFcmPreflightHealthPort(process.env.PORT));
  const preflight = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    env: process.env,
    stdio: 'inherit',
  });
  const stop = () => {
    preflight.kill('SIGTERM');
    healthServer.close();
  };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  preflight.once('error', () => {
    process.stderr.write('FCM access preflight failed.\n');
    process.exitCode = 1;
  });
  preflight.once('exit', (code) => {
    if (code !== 0) {
      process.exitCode = 1;
    }
  });
} else {
  let summarizeFailure: ((error: unknown) => unknown) | undefined;
  try {
    const runtime = await import('@gaia-framework/backend-core');
    summarizeFailure = runtime.summarizeFcmAccessPreflightFailure;
    const { runFcmAccessPreflightCommand } = runtime;
    const result = await runFcmAccessPreflightCommand();
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    // Authentication-library failures may contain provider response details.
    // Emit only the bounded stage/status summary produced by backend-core.
    let failure: unknown = { authenticated: false, stage: 'unknown' };
    try {
      failure = summarizeFailure?.(error) ?? failure;
    } catch {
      // The command boundary remains fail-closed even if a future summarizer regresses.
    }
    process.stderr.write(`${JSON.stringify(failure)}\n`);
    process.exitCode = 1;
  }
}
