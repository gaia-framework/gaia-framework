import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MachineManagementConnection } from '../transport/MachineConnection.js';
import { serveMachineConnection } from './runMachineAgent.js';

test('service termination during preflight drains the connection without starting it', async () => {
  let finishPreflight!: (connection: MachineManagementConnection) => void;
  const preflight = new Promise<MachineManagementConnection>(resolve => { finishPreflight = resolve; });
  const events: string[] = [];

  const serving = serveMachineConnection(() => preflight);
  process.emit('SIGTERM');
  finishPreflight({
    start: async () => { events.push('start'); },
    stop: () => { events.push('stop'); },
    stopAndDrain: async () => { events.push('drain'); },
    requestKeyRotation: async () => {},
  });

  await serving;
  assert.deepEqual(events, ['drain']);
});

test('service termination interrupts startup and removes signal handlers even when the drain fails', async () => {
  let notifyStarting!: () => void, finishStarting!: () => void;
  const starting = new Promise<void>(resolve => { notifyStarting = resolve; });
  const stopped = new Promise<void>(resolve => { finishStarting = resolve; });
  const failure = new Error('journal seal failed');
  const signals = ['SIGINT', 'SIGTERM', 'SIGUSR1'] as const;
  const listeners = signals.map(signal => process.listenerCount(signal));

  const serving = serveMachineConnection(async () => ({
    start: async () => { notifyStarting(); await stopped; },
    stop: () => { finishStarting(); },
    stopAndDrain: async () => { throw failure; },
    requestKeyRotation: async () => {},
  }));
  await starting;
  process.emit('SIGINT');

  await assert.rejects(serving, error => error === failure);
  assert.deepEqual(signals.map(signal => process.listenerCount(signal)), listeners);
});
