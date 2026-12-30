import { createHash, randomUUID } from 'node:crypto';
import { adapters } from '@gaia-framework/action-executor-core/debug';
import { requireCode, type Grant, type Task } from '../../../../modules/code/domain/Session.js';
import type { Repository } from '../../../../modules/code/infrastructure/repository/Repository.js';
import type { LocalRepository } from '../../workspace/LocalRepository.js';
import { Workspace } from './Workspace.js';
import { PrivateBrowser } from './PrivateBrowser.js';
import { size, website, type BrowserDriver, type Command, type Target } from '../Protocol.js';

export interface Access {
  grant: Grant;
  task: Task;
  key: string;
  repository: Repository | LocalRepository;
  computers?: import('./Computers.js').Computers;
  desktop?: import('../desktop/DesktopShares.js').DesktopShares;
  verify(): Promise<void>;
}

export interface Destination {
  target: Target;
  agent: boolean;
  open(input: Command): Promise<BrowserDriver>;
}

function privateOrigins(grant: Grant) {
  const configured = grant.browser?.origins;
  if (!Array.isArray(configured)) return [];
  return configured.filter((origin) => {
    try {
      return new URL(origin).origin === origin && new URL(origin).protocol === 'https:';
    } catch {
      return false;
    }
  });
}

export async function targets(access: Access): Promise<Destination[]> {
  const { grant, task, repository } = access;
  const options: Destination[] = [];
  if (!grant.interactive || !grant.browser || task.routine) return options;
  if (
    grant.shell &&
    grant.browser.workspace === true &&
    (grant.local || adapters().some((a) => a.id === 'browser'))
  ) {
    options.push({
      target: {
        id: 'workspace',
        kind: 'workspace',
        label: 'Workspace preview',
        hint: 'Saved project files only. Reopen to include new changes.',
      },
      agent: grant.agentDebug === true,
      async open(input) {
        requireCode(
          task.review && task.state === 'review',
          'Finish the current turn before opening a snapshot.',
          409,
        );
        const browser = new Workspace(
          task,
          repository,
          createHash('sha256').update(randomUUID()).digest('hex'),
          input.address || 'index.html',
          size(input),
        );
        try {
          await browser.open();
          return browser;
        } catch (error) {
          await browser.close().catch(() => {});
          throw error;
        }
      },
    });
  }
  const origins = privateOrigins(grant);
  if (origins.length) {
    options.push({
      target: {
        id: 'private',
        kind: 'private',
        label: 'Private browser',
        origins,
        hint: 'Approved websites only. Site data is cleared on close.',
      },
      agent: grant.agentDebug === true,
      async open(input) {
        const address = website(input.address, origins);
        const browser = new PrivateBrowser(origins, size(input));
        try {
          await browser.open(address);
          return browser;
        } catch (error) {
          await browser.close().catch(() => {});
          throw error;
        }
      },
    });
  }
  options.push(...(access.desktop?.targets(access) ?? []));
  if (grant.browser.computers?.length) {
    options.push(...((await access.computers?.targets(access).catch(() => [])) ?? []));
  }
  return options;
}
