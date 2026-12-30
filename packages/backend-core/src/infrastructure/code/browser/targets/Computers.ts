import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { requireCode } from '../../../../modules/code/domain/Session.js';
import { digest } from '../../../../modules/code/infrastructure/persistence/Journal.js';
import {
  WorkspaceGuiHumanService,
  type WorkspaceGuiHumanView,
  type WorkspaceGuiHumanInput,
} from '../../../../modules/workspaces/application/services/gui/WorkspaceGuiHumanService.js';
import type { HumanAuthorizationSession } from '../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { ComputerAppService } from '../../../../shared/application/services/computers/ComputerAppService.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { getActiveContainer } from '../../../runtime/runtimeContext.js';
import type { BrowserDriver, Command } from '../Protocol.js';
import type { Access, Destination } from './Targets.js';

type Approval = {
  session: HumanAuthorizationSession;
  computerId: string;
  until: number;
};

// A Code credential alone is never a human GUI claim. The Assistant must
// explicitly include a Computer when pairing from a verified human session.
export class Computers {
  private readonly grants = new Map<string, Approval>();

  constructor(
    lifetime: AbortSignal,
    private readonly services = () => ({
      runs: getActiveContainer().get<WorkspaceRunAppService>(SharedTypes.WorkspaceRunAppService),
      gui: getActiveContainer().get(WorkspaceGuiHumanService),
    }),
    private readonly computerName = async (owner: string, id: string) => {
      const service = getActiveContainer().get<ComputerAppService>(SharedTypes.ComputerAppService);
      return (await service.inspect(owner, id)).name;
    },
  ) {
    const timer = setInterval(() => {
      for (const [key, approval] of this.grants) {
        if (approval.until <= Date.now()) this.grants.delete(key);
      }
    }, 60_000).unref();
    lifetime.addEventListener(
      'abort',
      () => {
        clearInterval(timer);
        this.grants.clear();
      },
      { once: true },
    );
  }

  authorize(request: AuthenticatedRequest, computerId: string, allowed: string[]): Approval {
    const version = request.user?.authSessionVersion ?? 0;
    requireCode(
      request.authType === 'bearer' &&
        request.userType !== 'service' &&
        !request.actorServiceUserId &&
        request.userId &&
        request.sessionId &&
        request.accessExpiresAt &&
        Number.isSafeInteger(version) &&
        version >= 0 &&
        allowed.includes(computerId),
      'Pair this Computer from an authorized Assistant session.',
      403,
    );
    const accessExpiresAt = request.accessExpiresAt.getTime();
    requireCode(accessExpiresAt > Date.now(), 'Computer authorization expired.', 401);
    return {
      session: {
        userId: request.userId,
        sessionId: request.sessionId,
        authSessionVersion: version,
        accessExpiresAt,
      },
      computerId,
      until: accessExpiresAt,
    };
  }

  async available(request: AuthenticatedRequest, allowed: string[]): Promise<string[]> {
    if (!allowed.length) return [];
    const { session } = this.authorize(request, allowed[0], allowed);
    const { runs } = this.services();
    const active = await runs.listActiveRuns(session.userId);
    return [...new Set(allowed)].filter((id) =>
      active.some(
        (run) =>
          run.userId === session.userId &&
          run.status === 'running' &&
          run.computerId === id &&
          run.gui &&
          run.generation &&
          run.parentRunId,
      ),
    );
  }

  offer(code: string, approval: Approval, expiresAt: string) {
    this.grants.set(digest(code), { ...approval, until: Math.min(approval.until, Date.parse(expiresAt)) });
  }

  bind(code: string, token: string) {
    const offer = this.grants.get(digest(code));
    this.grants.delete(digest(code));
    if (offer && offer.until > Date.now()) {
      this.grants.set(digest(token), { ...offer, until: offer.session.accessExpiresAt });
    }
  }

  revoke(key: string) {
    this.grants.delete(key);
  }

  async targets(access: Access): Promise<Destination[]> {
    const approval = this.grants.get(access.key);
    if (
      !approval ||
      approval.until <= Date.now() + 15_000 ||
      approval.session.userId !== access.task.owner ||
      !access.grant.browser?.computers?.includes(approval.computerId)
    )
      return [];
    const { session, computerId } = approval;
    const { runs, gui } = this.services();
    const options: Destination[] = [];
    for (const run of await runs.listActiveRuns(session.userId)) {
      if (
        !run.gui ||
        run.status !== 'running' ||
        !run.generation ||
        !run.parentRunId ||
        run.userId !== session.userId ||
        run.computerId !== computerId
      )
        continue;
      const view = { viewId: randomUUID(), generation: run.generation, parentRunId: run.parentRunId };
      const current = await gui.inspect(run.id, session, view).catch(() => undefined);
      if (!current || current.control?.controller.kind === 'human') continue;
      options.push({
        target: {
          id: 'computer-' + run.id + '-' + view.generation,
          label: run.id.slice(0, 8),
          kind: 'computer',
          hint: 'Manual control of a private desktop. Stop to return control to its original run.',
        },
        agent: false,
        open: async () => {
          requireCode(
            this.grants.get(access.key) === approval && approval.until > Date.now(),
            'Pair again.',
            401,
          );
          const acquired = await gui.control(
            run.id,
            session,
            view,
            current.control?.revision ?? null,
            'human',
          );
          requireCode(
            acquired.control?.controller.kind === 'human' &&
              acquired.control.controller.sessionId === acquired.controllerId,
            'Desktop control changed.',
            409,
          );
          return new ComputerView(
            gui,
            session,
            view,
            run.id,
            acquired.control.revision,
            acquired.controllerId,
          );
        },
      });
    }
    // One paired Computer can have several active desktops. Only show a
    // run suffix when the owner needs to distinguish them.
    if (options.length) {
      const name = await this.computerName(session.userId, computerId).catch(() => undefined);
      const display = name?.trim().replace(/\s+/g, ' ');
      const label = display ? 'Computer · ' + Array.from(display).slice(0, 40).join('') : 'Computer';
      for (const { target } of options) {
        target.label = options.length > 1 ? label + ' · ' + target.label : label;
      }
    }
    return options;
  }
}

const desktopKeys: Record<string, string[]> = {
  Enter: ['Return'],
  'Shift+Tab': ['shift', 'Tab'],
  Backspace: ['BackSpace'],
  PageUp: ['Prior'],
  PageDown: ['Next'],
  Space: ['space'],
  ArrowUp: ['Up'],
  ArrowDown: ['Down'],
  ArrowLeft: ['Left'],
  ArrowRight: ['Right'],
};

function wheel(delta = 0) {
  return Math.sign(delta) * (Math.abs(delta) > 120 ? 100 : 50);
}

function desktopInput(cmd: Command): WorkspaceGuiHumanInput {
  const operationId = randomUUID();
  const { x, y } = cmd;
  switch (cmd.op) {
    case 'click':
      return { operationId, action: 'gui_click', payload: { x, y, button: 1 } };
    case 'scroll':
      return {
        operationId,
        action: 'gui_scroll',
        payload: { x, y, scroll_x: wheel(cmd.deltaX), scroll_y: wheel(cmd.deltaY) },
      };
    case 'text':
      return { operationId, action: 'gui_type', payload: { text: cmd.text } };
    case 'key':
      return { operationId, action: 'gui_keypress', payload: { keys: desktopKeys[cmd.key!] ?? [cmd.key!] } };
    default:
      throw new Error('Unsupported desktop action.');
  }
}

class ComputerView implements BrowserDriver {
  readonly actions = ['click', 'scroll', 'key', 'text'];
  get returnBy() {
    // Reserve time for the original human session to authorize handback.
    return this.session.accessExpiresAt - 15_000;
  }

  private returned = false;
  private settling?: Promise<void>;

  constructor(
    private readonly gui: WorkspaceGuiHumanService,
    private readonly session: HumanAuthorizationSession,
    private readonly view: WorkspaceGuiHumanView,
    private readonly id: string,
    private revision: number,
    private readonly controllerId: string,
  ) {}

  async perform(cmd: Command) {
    const current = await this.gui.inspect(this.id, this.session, this.view);
    requireCode(
      !this.returned &&
        current.control?.revision === this.revision &&
        current.control.controller.kind === 'human' &&
        current.control.controller.sessionId === this.controllerId,
      'Desktop control changed.',
      410,
    );
    if (cmd.op !== 'read') {
      // Close may arrive while the desktop is acknowledging an input. The
      // receipt owns the next revision even on failure. Do not dispatch twice.
      this.settling = this.gui
        .input(this.id, this.session, this.view, this.revision, desktopInput(cmd))
        .then((result) => {
          this.revision = result.controlRevision ?? this.revision;
          requireCode(result.success && !this.returned, 'Verify desktop state before retrying.', 410);
        });
      try {
        await this.settling;
      } finally {
        this.settling = undefined;
      }
    }
    const result = await this.gui.screenshot(this.id, this.session, this.view, randomUUID());
    const data = result.payload;
    requireCode(
      result.success &&
        data &&
        typeof data === 'object' &&
        'image' in data &&
        typeof data.image === 'string' &&
        data.image.length < 16_777_216,
      'Desktop unavailable.',
      410,
    );
    const { data: image, info } = await sharp(Buffer.from(data.image, 'base64'), {
      limitInputPixels: 16777216,
    })
      .jpeg({ quality: 70 })
      .toBuffer({ resolveWithObject: true });
    return {
      address: 'Private desktop',
      width: info.width,
      height: info.height,
      jpeg: image.toString('base64'),
    };
  }

  async close() {
    if (this.returned) return;
    this.returned = true;
    await this.settling?.catch(() => {});
    await this.gui.control(this.id, this.session, this.view, this.revision, 'run');
  }
}
