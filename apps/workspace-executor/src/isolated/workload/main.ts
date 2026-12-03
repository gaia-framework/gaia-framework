import { WorkloadRuntime } from './WorkloadRuntime.js';
import { workloadConfiguration } from './WorkloadConfiguration.js';

async function main(): Promise<void> {
  if (process.platform !== 'linux') throw new Error('Isolated workloads require Linux');
  const { binding, gui, browser } = workloadConfiguration(process.env);
  const runtime = new WorkloadRuntime(binding, gui, browser);
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void runtime.stop().catch(() => { process.exitCode = 1; }); });
  await runtime.start();
}
void main().catch(() => {
  console.error('Isolated workload startup failed');
  process.exitCode = 1;
});
