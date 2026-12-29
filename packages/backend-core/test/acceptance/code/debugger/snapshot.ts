import assert from 'node:assert/strict';
import type { DebugSession } from '@gaia-framework/action-executor-core/debug';

export function snapshot(debug: DebugSession) {
  const state = debug.snapshot;
  assert.ok(state, 'The debugger must expose its state after starting');
  return state;
}
