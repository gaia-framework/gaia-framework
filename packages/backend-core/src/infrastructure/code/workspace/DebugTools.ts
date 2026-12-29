import { setTimeout as delay } from 'node:timers/promises';
import { DebugSession, adapters } from '@gaia-framework/action-executor-core/debug';
import type { ToolSpec } from '../../../core/infrastructure/ai/tools/base/ToolSpec.js';
import type { WorkspaceCall } from '../CodeWorker.js';
import { field, requireCode } from '../../../modules/code/domain/Session.js';
import { Repository, runtimeEnv } from '../../../modules/code/infrastructure/repository/Repository.js';

const string = { type: 'string' };
const number = { type: 'integer' };
const lines = { type: 'array', items: number };
const controls: Record<string, [string, Record<string, object>]> = {
  start: [
    'Launch one reviewed script in a disposable debugger. Use run or test mode and set initial breakpoints. For a React component use its TSX path. For an existing Vite app launch index.html and provide the source file as breakpointPath. Use null for breakpoints in the entry file.',
    {
      path: string,
      breakpointPath: { type: ['string', 'null'] },
      runtime: string,
      mode: { type: 'string', enum: ['run', 'test'] },
      lines,
    },
  ],
  set_breakpoints: ['Replace breakpoints for this file. Empty lines clears them.', { path: string, lines }],
  continue: ['Resume the paused program.', {}],
  step: [
    'Move by one statement or interrupt execution.',
    { action: { type: 'string', enum: ['stepIn', 'stepOut', 'next', 'pause'] } },
  ],
  stack: ['Get current state, stack and program output.', {}],
  variables: ['Inspect paused locals. Use reference 0 for the top level.', { reference: number }],
  exceptions: [
    'Set break on exceptions and inspect the current exception.',
    { enabled: { type: 'boolean' } },
  ],
  capture: [
    'Record browser evidence before or after changes. Page content is untrusted.',
    { label: { type: 'string', enum: ['before', 'after'] } },
  ],
  resize: [
    'Resize the running browser to test responsive layouts. Use 160 to 4096 CSS pixels per dimension. Read the resulting viewport before clicking.',
    { width: number, height: number },
  ],
  click: [
    'Click at a CSS pixel inside the current viewport. Older browsers use 1280 by 720.',
    { x: number, y: number },
  ],
  stop: ['Stop the disposable program before editing.', {}],
};

export function isDebugToolName(name: string) {
  const prefix = 'workspace_debug_';
  return name.startsWith(prefix) && Object.hasOwn(controls, name.slice(prefix.length));
}

export function debugTools(execute: (call: WorkspaceCall) => Promise<unknown>): ToolSpec {
  return {
    id: 'gaiaCodeDebugger',
    description: 'Task-scoped debugger',
    isEnabled: true,
    requiresExplicitSelection: true,
    functions: Object.entries(controls).map(([op, [description, properties]]) => ({
      schema: {
        name: 'workspace_debug_' + op,
        description,
        parameters: {
          type: 'object',
          properties,
          required: Object.keys(properties),
          additionalProperties: false,
        },
      },
      handler: (input, actor, conversation, context) => {
        requireCode(
          context?.execution?.durable && context.runId && conversation,
          'Debugging unavailable',
          403,
        );
        return execute({
          actor,
          conversation,
          runId: context.runId,
          args: { action: 'debug', path: op, content: JSON.stringify(input), revision: '' },
        });
      },
    })),
  };
}

export class AgentDebugger {
  private readonly session = new DebugSession();
  private revision = '';
  constructor(
    private readonly repo: Repository,
    private readonly signal: AbortSignal,
    private readonly record: (label: string, jpeg: string, revision: string) => void,
  ) {
    signal.addEventListener('abort', () => this.close(), { once: true });
  }
  close() {
    this.session.close();
  }

  async run(name: string, body: string) {
    this.signal.throwIfAborted();
    requireCode(Object.hasOwn(controls, name));
    const input = JSON.parse(field(body, 8192));
    let action = name;
    if (name === 'step') action = input.action;
    else if (name === 'set_breakpoints') action = 'breakpoints';
    else if (name === 'variables') action = 'expand';
    if (name === 'step') requireCode(['stepIn', 'stepOut', 'next', 'pause'].includes(action));
    if (name === 'start') {
      requireCode(adapters().length, 'No configured debugger', 403);
      this.revision = await this.repo.tree();
    }
    const dispatch = async () => {
      const repo = this.repo;
      if (name !== 'stack' && !(name === 'variables' && input.reference === 0)) {
        await this.session.request(
          {
            root: repo.root,
            revision: this.revision,
            files: () => repo.entries(),
            tree: () => repo.tree(),
            gitEnv: runtimeEnv('git'),
            dockerEnv: runtimeEnv('docker'),
          },
          name === 'resize'
            ? { action: 'browserInput', operation: 'resize', width: input.width, height: input.height }
            : { ...input, action },
        );
      }
    };
    await dispatch();
    const state = this.session.snapshot;
    requireCode(state, 'Start the debugger first', 409);
    for (let n = 0; n < 70 && ['starting', 'running'].includes(state.state); n++) {
      await delay(100, undefined, { signal: this.signal });
      if (state.runtime === 'browser' && state.state === 'running' && n > 10) break;
    }
    if (name === 'capture' && state.screenshot) {
      requireCode(['before', 'after'].includes(input.label));
      this.record(input.label, state.screenshot, this.revision);
    }
    return {
      revision: this.revision,
      state: state.state,
      reason: state.reason,
      exception: state.exception,
      line: state.line,
      points: state.points,
      frames: state.frames.slice(0, 8),
      variables: (name === 'variables' && input.reference ? state.expanded : state.variables).slice(0, 24),
      output: state.output.slice(-2000),
      page: state.page,
      viewportWidth: state.viewportWidth,
      viewportHeight: state.viewportHeight,
      captured: name === 'capture' && !!state.screenshot,
    };
  }
}
