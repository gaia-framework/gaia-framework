import { randomUUID } from 'node:crypto';
import { DebugError } from '@gaia-framework/action-executor-core/debug';
import { CodeError, requireCode } from '../../../modules/code/domain/Session.js';
import type { Selector } from './chat/ChatTabs.js';
import { BrowserSession } from './Session.js';
import { targets, type Access, type Destination } from './targets/Targets.js';
import type { Command } from './Protocol.js';

type Input = Command & { id?: string; version?: number; targetId?: string };

class BrowserCapacityError extends CodeError {
  constructor() {
    super(429, 'Browser capacity reached.');
  }
}

// Only a refused launch proves the worker did not act. Leave authorization,
// capture and input errors on their normal cancellation and recovery paths.
function workerDestination(option: Destination): Destination {
  return {
    ...option,
    async open(input) {
      try {
        return await option.open(input);
      } catch (error) {
        if (option.target.kind === 'workspace' && error instanceof DebugError && error.status === 429) {
          throw new BrowserCapacityError();
        }
        throw error;
      }
    },
  };
}

export class BrowserHub {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly opening = new Set<string>();
  private readonly grants = new Map<string, Access>();

  constructor(
    private readonly lifetime: AbortSignal,
    private readonly discover = targets,
  ) {
    lifetime.addEventListener(
      'abort',
      () => {
        for (const session of this.sessions.values()) void session.close();
      },
      { once: true },
    );
  }

  async disconnect(key: string) {
    await Promise.all([...this.sessions.values()].filter((s) => s.key === key).map((s) => s.close()));
  }

  active(task: string, key?: string) {
    const session = this.sessions.get(task);
    return session && session.key === key ? session : undefined;
  }

  private async start(
    scope: string,
    access: Access,
    option: Destination,
    input: Input,
    signal?: AbortSignal,
  ) {
    requireCode(!this.opening.has(scope) && !this.sessions.has(scope), 'A browser is already open.', 409);
    if (this.sessions.size + this.opening.size >= 12) throw new BrowserCapacityError();
    this.opening.add(scope);
    try {
      signal?.throwIfAborted();
      await access.verify();
      signal?.throwIfAborted();
      const driver = await option.open(input);
      const session = new BrowserSession(
        access.key,
        option.target,
        driver,
        option.agent,
        access.verify,
        () => {
          signal?.removeEventListener('abort', closeOnAbort);
          for (const [name, child] of this.sessions) {
            if (name.startsWith(session.id + '/')) void child.close();
          }
          this.sessions.delete(scope);
          this.grants.delete(scope);
        },
      );
      const closeOnAbort = () => void session.close();
      this.sessions.set(scope, session);
      this.grants.set(scope, access);
      try {
        this.lifetime.throwIfAborted();
        signal?.throwIfAborted();
        // Own the session as soon as the driver opens. A cancelled tool may
        // still be awaiting its first frame when the job finishes.
        signal?.addEventListener('abort', closeOnAbort, { once: true });
        await access.verify();
        signal?.throwIfAborted();
        return session;
      } catch (error) {
        await session.close();
        throw error;
      }
    } finally {
      this.opening.delete(scope);
    }
  }

  async fromChat(access: Access, selector: Selector, signal: AbortSignal) {
    const { desktop, task, grant } = access;
    requireCode(
      desktop && grant.agentDebug && grant.interactive && !task.routine,
      'Chrome access is unavailable.',
      403,
    );
    const session = await this.start(
      task.id,
      access,
      {
        target: {
          id: 'chrome-chat',
          kind: 'chrome',
          label: 'Chrome · From chat',
          hint: 'Access for this turn',
        },
        agent: true,
        open: () => desktop.fromChat(access, selector, signal),
      },
      { op: 'open' },
      signal,
    );
    try {
      const view = await session.human({ op: 'read' }, 0);
      signal.throwIfAborted();
      await session.human({ op: 'release' }, view.version);
      signal.throwIfAborted();
      return session;
    } catch (error) {
      await session.close();
      signal.throwIfAborted();
      throw error;
    }
  }

  async request(access: Access, input: Input) {
    this.lifetime.throwIfAborted();
    const scope = access.task.id;
    const current = this.active(scope, access.key);
    if (input.op === 'list') {
      const options = await this.discover(access);
      return {
        targets: options.map((option) => option.target),
        session: current ? await current.human({ op: 'read' }, 0) : undefined,
      };
    }
    if (input.op === 'open') {
      const option = (await this.discover(access)).find((item) => item.target.id === input.targetId);
      requireCode(option, 'Browser destination unavailable.', 403);
      const session = await this.start(scope, access, option, input);
      try {
        return await session.human({ op: 'read' }, 0);
      } catch (error) {
        await session.close();
        throw error;
      }
    }
    requireCode(current && input.id === current.id, 'Browser session ended.', 410);
    if (input.op === 'takeover' && current.delegated) {
      const result = await current.human(input, input.version ?? -1);
      await this.finish(current);
      return result;
    }
    if (input.op === 'close') {
      await current.close();
      return { closed: true };
    }
    return current.human(input, input.version ?? -1);
  }

  // Workers receive a fresh profile or project snapshot, never a connected tab,
  // user cookies, an Assistant desktop or any input from the lead's browser.
  async worker(parent: BrowserSession, workerId: string, input: Command, signal: AbortSignal) {
    const entry = [...this.sessions].find(([, value]) => value === parent);
    const access = entry && this.grants.get(entry[0]);
    requireCode(
      access?.grant.browser?.workers === true &&
        parent.delegated &&
        ['private', 'workspace'].includes(parent.target.kind) &&
        !access.grant.local,
      'Isolated worker browsers not enabled.',
      403,
    );
    const scope = parent.id + '/' + workerId;
    const check = () => {
      signal.throwIfAborted();
      requireCode(
        parent.delegated && this.sessions.get(access.task.id) === parent,
        'Browser access ended.',
        403,
      );
    };
    check();
    let session = this.sessions.get(scope);
    if (!session) {
      const option = (await this.discover(access)).find((item) => item.target.id === parent.target.id);
      requireCode(option?.agent, 'Worker browser unavailable.', 403);
      const selected = await parent.human({ op: 'read' }, 0);
      check();
      const child = await this.start(
        scope,
        {
          ...access,
          key: randomUUID(),
          verify: async () => {
            await access.verify();
            check();
          },
        },
        workerDestination(option),
        { op: 'open', address: selected.address },
      ).catch((error: unknown) => {
        if (error instanceof BrowserCapacityError) return undefined;
        throw error;
      });
      if (!child) {
        check();
        return {
          error: 'All isolated browser slots are busy. No action ran. Report the blocker or wait for a slot and start with read.',
        };
      }
      const close = () => void child.close();
      if (signal.aborted) close();
      else signal.addEventListener('abort', close, { once: true });
      await child.human({ op: 'release' }, 1);
      session = child;
    }
    if (input.op === 'screenshot') return { error: 'Worker browsers support structured read. Use read.' };
    return session.agent(input);
  }

  async finish(session: BrowserSession) {
    session.reclaim();
    const group = [...this.sessions].filter(([scope]) => scope.startsWith(session.id + '/'));
    await Promise.all(group.map(([, child]) => child.close()));
  }
}

export function browserError(error: unknown): never {
  if (error instanceof CodeError) throw error;
  throw new CodeError(503, 'Browser unavailable. Check the destination and try again.');
}
