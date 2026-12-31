import { randomUUID } from 'node:crypto';
import { CodeError, field, requireCode } from '../../../modules/code/domain/Session.js';
import { command, type BrowserDriver, type Command, type Frame, type Target } from './Protocol.js';

type Actor = 'human' | 'agent';
type Event = { actor: Actor; title: string; at: string; id: string };
const navigation = new Set(['navigate', 'newTab', 'selectTab', 'closeTab', 'back', 'forward', 'reload']);

function changedPage(previous: Frame, next: Frame) {
  return (
    previous.address !== next.address ||
    previous.tabs?.find((tab) => tab.active)?.id !== next.tabs?.find((tab) => tab.active)?.id
  );
}

const labels: Record<string, string> = {
  click: 'Clicked the page',
  scroll: 'Scrolled',
  key: 'Pressed a key',
  text: 'Entered text',
  back: 'Went back',
  forward: 'Went forward',
  navigate: 'Opened a page',
  reload: 'Reloaded the page',
  newTab: 'Opened a tab',
  closeTab: 'Closed a tab',
  selectTab: 'Changed tabs',
  resize: 'Resized the page',
};

export class BrowserSession {
  readonly id = randomUUID();
  private controller: Actor = 'human';
  private version = 1;
  private readonly events: Event[] = [];
  private count = 0;
  private frame?: Frame;
  private lastRead = 0;
  private queue = Promise.resolve();
  private pending = 0;
  private closed = false;
  private readonly idle: NodeJS.Timeout;
  private checkTimer?: NodeJS.Timeout;

  constructor(
    readonly key: string,
    readonly target: Target,
    private readonly driver: BrowserDriver,
    readonly agentAllowed: boolean,
    readonly verify: () => Promise<void>,
    private readonly onClose: () => void,
    idleMs = 30 * 60_000,
  ) {
    this.idle = setTimeout(() => void this.close(), idleMs);
    this.idle.unref();
    this.record(target.kind === 'computer' ? 'Opened desktop' : 'Opened browser');
    this.scheduleCheck();
  }

  // Revoked access also tears down unattended, hidden panes. These checks
  // never capture a page or extend the inactivity deadline.
  private scheduleCheck() {
    if (this.closed) return;
    const remaining = (this.driver.returnBy ?? Infinity) - Date.now();
    this.checkTimer = setTimeout(
      async () => {
        if (this.closed) return;
        if (Date.now() >= (this.driver.returnBy ?? Infinity)) return this.close();
        try {
          await this.authorize();
          this.scheduleCheck();
        } catch {
          await this.close();
        }
      },
      Math.max(0, Math.min(60_000, remaining)),
    ).unref();
  }

  get delegated() {
    return !this.closed && this.controller === 'agent';
  }

  get summary() {
    return {
      target: this.target.label,
      controller: this.controller,
      title: this.events.at(-1)!.title,
      count: this.count,
    };
  }

  private record(title: string, actor: Actor = this.controller) {
    this.count++;
    this.events.push({ actor, title, id: randomUUID(), at: new Date().toISOString() });
    if (this.events.length > 40) this.events.shift();
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.version++;
    clearTimeout(this.idle);
    clearTimeout(this.checkTimer);
    this.frame = undefined;
    this.onClose();
    await this.driver.close().catch(() => {});
  }

  reclaim() {
    if (!this.delegated) return;
    this.version++;
    this.controller = 'human';
    this.driver.control?.('human');
    this.record('Control returned to you');
  }

  private async authorize() {
    requireCode(!this.closed, 'Browser session ended.', 410);
    try {
      await this.verify();
    } catch (error) {
      await this.close();
      throw error;
    }
    requireCode(!this.closed, 'Browser session ended.', 410);
  }


  private async checkRelease(actor: Actor) {
    requireCode(
      actor === 'human' && this.controller === 'human' && this.agentAllowed,
      'Agent control unavailable.',
      403,
    );
    // A background navigation must invalidate an outstanding confirmation.
    if (this.frame && this.target.kind === 'private') {
      const current = await this.driver.perform({ op: 'read' });
      await this.authorize();
      const changed = changedPage(this.frame, current);
      this.frame = current;
      this.lastRead = Date.now();
      if (changed) {
        this.version++;
        throw new CodeError(409, 'The page changed. Review it before sharing.');
      }
    }
  }
  private async act(input: Command, actor: Actor, version: number) {
    await this.authorize();
    const { op } = input;
    requireCode(op === 'read' || version === this.version, 'Browser control changed. Refresh first.', 409);
    requireCode(
      actor === 'human' || (this.delegated && version === this.version),
      'The user has control. Wait for an explicit handoff.',
      409,
    );
    if (op === 'release') {
      await this.checkRelease(actor);
    } else if (op === 'takeover') {
      requireCode(actor === 'human', 'Manual takeover only.', 403);
      this.reclaim();
    } else if (op !== 'read') {
      requireCode(this.controller === actor && this.driver.actions.includes(op), 'Input unavailable.', 409);
    }
    const readOnly = ['read', 'release', 'takeover'].includes(op);
    if (!readOnly || !this.frame || Date.now() - this.lastRead > 350) {
      const packet = readOnly ? { op: 'read' } : command(input, this.frame!, this.target);
      this.lastRead = 0;
      const frame = await this.driver.perform(packet);
      await this.authorize();
      requireCode(actor === 'human' || this.delegated, 'Control returned to user.', 409);
      // Bump on explicit navigation even when two tabs serve the same URL.
      // Takeover stays valid while an agent drives its own navigation.
      if (
        this.controller === 'human' &&
        this.frame &&
        (navigation.has(op) || changedPage(this.frame, frame))
      ) {
        this.version++;
      }
      this.frame = frame;
      this.lastRead = Date.now();
    }
    if (op === 'release') this.releaseToAgent(version);
    this.recordAction(op, actor, readOnly);
    this.idle.refresh();
    return this.frame;
  }

  private releaseToAgent(version: number) {
    requireCode(version === this.version, 'Review the new page before sharing.', 409);
    this.version++;
    this.controller = 'agent';
    this.driver.control?.('agent');
    // Handoff can synchronously trigger cancellation and release the frame.
    requireCode(!this.closed, 'Browser session ended.', 410);
    this.record('Shared with the coding agent', 'human');
  }

  private recordAction(op: Command['op'], actor: Actor, readOnly: boolean) {
    if (!readOnly) {
      const desktopClick = this.target.kind === 'computer' && op === 'click';
      this.record(desktopClick ? 'Clicked the desktop' : labels[op] ?? 'Used browser');
    }
    if (actor === 'agent' && op === 'read') this.record('Inspected the page');
  }

  // One physical action at a time. A lost response must never replay a click.
  private async request(input: Command, actor: Actor, version: number) {
    requireCode(this.pending < 8, 'Browser busy. Wait for the current action.', 429);
    this.pending++;
    const turn = this.queue.then(() => this.act(input, actor, version));
    this.queue = turn.then(
      () => {},
      () => {},
    );
    try {
      return await turn;
    } catch (error) {
      if (error instanceof CodeError && error.status < 500 && error.status !== 410) throw error;
      await this.close();
      throw new CodeError(410, 'Browser disconnected. Verify the last action before reopening.');
    } finally {
      this.pending--;
    }
  }

  async human(input: Command, version: number) {
    const frame = await this.request(input, 'human', version);
    const actions = this.delegated
      ? ['takeover']
      : [...this.driver.actions, ...(this.agentAllowed ? ['release'] : [])];
    const { address, width, height, jpeg, tabs = [] } = frame;
    return {
      id: this.id,
      version: this.version,
      targetId: this.target.id,
      kind: this.target.kind,
      label: this.target.label,
      controller: this.controller,
      actions: [...actions, 'close'],
      address,
      width,
      height,
      jpeg,
      tabs,
      agentAllowed: this.agentAllowed,
      events: [...this.events],
    };
  }

  async screenshot() {
    const frame = await this.request({ op: 'read' }, 'agent', this.version);
    requireCode(
      frame.jpeg && frame.jpeg.startsWith('/9j/') && this.delegated,
      'Visual capture unavailable.',
      409,
    );
    this.record('Captured a screenshot');
    // Only a deliberate screenshot of a versioned project preview can become
    // review evidence. Live reads and desktop or external pages stay out.
    const revision = this.target.kind === 'workspace' && this.driver.workspaceRevision;
    const evidence = revision && frame.jpeg.length < 500_000
      ? { label: 'Workspace preview', jpeg: frame.jpeg, revision }
      : undefined;
    return {
      images: [{ type: 'input_image', detail: 'high', image_url: 'data:image/jpeg;base64,' + frame.jpeg }],
      evidence,
    };
  }

  async agent(input: Command, vision = false) {
    const op = field(input.op, 24);
    requireCode(op === 'read' || this.driver.actions.includes(op), 'Browser action unavailable.', 403);
    const frame = await this.request(input, 'agent', this.version);
    const { jpeg: _jpeg, ...observation } = frame;
    return { ...observation, available: ['read', ...this.driver.actions, ...(vision ? ['screenshot'] : [])] };
  }
}
