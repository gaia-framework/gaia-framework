import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { BrowserStartupPage } from './BrowserStartupPage.js';
import { privateBrowserEnvironment } from './PrivateBrowserEnvironment.js';

const execute = promisify(execFile);
const home = '/workspace-home';
const profile = `${home}/.gaia-browser`;

/** Workload-owned browser only. No debug listener, remote control port or management credentials. */
export class PrivateFirefoxBrowser {
  private child?: ChildProcess;
  private closed?: Promise<void>;
  private stopPromise?: Promise<void>;
  private stopping = false;
  private failed = false;
  private started = false;
  private window?: string;
  private readonly startup = new BrowserStartupPage();

  constructor(private readonly unexpectedExit: () => void) { }

  async start(): Promise<void> {
    if (this.started || this.stopping) throw new Error('Private browser is not startable');
    this.started = true;
    try {
      await prepareProfile();
      if (this.stopping) throw new Error('Private browser stopped during preparation');
      const url = await this.startup.start();
      if (this.stopping) throw new Error('Private browser stopped during preparation');
      this.launch(url);
      await this.waitUntilReady();
      await this.startup.stop();
      this.assertCurrentChild();
    } catch {
      await this.stop();
      throw new Error('Private workload browser is unavailable');
    }
  }

  stop(): Promise<void> {
    this.stopPromise ??= this.stopBrowser();
    return this.stopPromise;
  }

  private launch(url: string): void {
    const env = privateBrowserEnvironment(process.env, process.getuid?.());
    const child = spawn('/usr/bin/firefox-esr', ['--no-remote', '--profile', profile, '--new-window', url],
      { env, stdio: 'ignore', detached: true });
    this.child = child;
    this.closed = new Promise<void>(resolve => {
      child.once('error', () => { this.failed = true; });
      child.once('close', () => {
        this.failed = true;
        resolve();
        if (!this.stopping) this.unexpectedExit();
      });
    });
  }

  private assertCurrentChild(): void {
    const child = this.child;
    if (!child?.pid || this.failed || this.stopping || child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Private browser stopped during startup');
    }
  }

  private async waitUntilReady(): Promise<void> {
    this.assertCurrentChild();
    const child = this.child;
    if (!child?.pid) throw new Error('Private browser child is unavailable');
    this.window = await waitForOwnedBrowserInputReadiness({
      pid: child.pid, title: this.startup.windowTitle,
      assertCurrent: () => {
        if (this.child !== child) {
          throw new Error('Private browser child changed');
        }
        this.assertCurrentChild();
      },
      execute: async args => (await execute('/usr/bin/xdotool', [...args], { timeout: 500, maxBuffer: 4096 })).stdout,
      // Keep the same bounded transcript on cold disks while allowing Firefox to initialize its profile.
      pause: () => delay(400), ready: () => this.startup.ready, arm: () => this.startup.armAcknowledgement(),
      retainOwnedWindow: window => {
        this.assertCurrentChild();
        this.window = window;
      },
    });
    this.assertCurrentChild();
    // Xvfb has no window manager to maximize Firefox. Fit the verified window to its own display.
    await execute('/usr/bin/xdotool', ['windowsize', this.window, '100%', '100%'], { timeout: 5000 });
    this.assertCurrentChild();
  }

  private async stopBrowser(): Promise<void> {
    this.stopping = true;
    await this.startup.stop();
    const child = this.child;
    if (!child || !this.closed) return;
    const running = child.exitCode === null && child.signalCode === null;
    const quitFailed = await this.beginQuit(child, running);
    const forced = await this.waitForExit(child);
    if (quitFailed || forced || running && child.exitCode !== 0) throw new Error('Private browser did not stop normally');
  }

  private async beginQuit(child: ChildProcess, running: boolean): Promise<boolean> {
    if (!running) {
      signalGroup(child, 'SIGTERM');
      return false;
    }
    try {
      await this.requestQuit(child);
      return false;
    }
    catch {
      signalGroup(child, 'SIGTERM');
      return true;
    }
  }

  private async waitForExit(child: ChildProcess): Promise<boolean> {
    let forced = false;
    const timer = setTimeout(() => {
      forced = true;
      signalGroup(child, 'SIGKILL');
    }, 10_000);
    try { await this.closed; } finally { clearTimeout(timer); }
    for (let attempt = 0; attempt < 100 && groupExists(child); attempt++) await delay(50);
    if (groupExists(child)) {
      signalGroup(child, 'SIGKILL');
      forced = true;
    }
    return forced;
  }

  private async requestQuit(child: ChildProcess): Promise<void> {
    if (!this.window) throw new Error('Private browser has no owned window');
    const owner = await execute('/usr/bin/xdotool', ['getwindowpid', this.window], { timeout: 1000, maxBuffer: 4096 });
    if (Number(owner.stdout.trim()) !== child.pid) throw new Error('Private browser window ownership changed');
    // An application quit flushes site databases. Signalling every content process first loses pending state.
    await execute('/usr/bin/xdotool', ['windowfocus', '--sync', this.window, 'key', '--clearmodifiers', 'ctrl+q'],
      { timeout: 1000, maxBuffer: 4096 });
  }
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try { process.kill(-child.pid, signal); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
}

function groupExists(child: ChildProcess): boolean {
  if (!child.pid) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') { return false; }
    throw error;
  }
}

async function prepareProfile(): Promise<void> {
  await requirePrivateDirectory(home);
  await mkdir(profile, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  await requirePrivateDirectory(profile);
  // These first-run UI preferences do not weaken the browser's sandbox or TLS checks.
  // Never overwrite a user's preferences on reattachment.
  await writeFile(`${profile}/user.js`, [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.aboutwelcome.enabled", false);',
    'user_pref("browser.startup.homepage_override.mstone", "ignore");',
    'user_pref("startup.homepage_welcome_url", "");',
    'user_pref("browser.warnOnQuit", false);',
    'user_pref("browser.warnOnQuitShortcut", false);',
  ].join('\n') + '\n', { mode: 0o600, flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
}

async function requirePrivateDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 || typeof process.getuid !== 'function'
    || info.uid !== process.getuid() || await realpath(directory) !== directory) throw new Error('Private browser storage is unavailable');
}

/** Controlled ports exercise selection DATA only; production always supplies its original child and tools. */
export interface OwnedBrowserInputReadiness {
  readonly pid: number;
  readonly title: string;
  assertCurrent(): void;
  execute(args: readonly string[]): Promise<string>;
  pause(): Promise<void>;
  ready(): boolean;
  arm(): void;
  retainOwnedWindow(window: string): void;
}

/** One shared 100-step budget; never dispatch a replacement while an accepted command is pending. */
export async function waitForOwnedBrowserInputReadiness(owner: OwnedBrowserInputReadiness): Promise<string> {
  if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 || !/^GAIA Workspace [a-f0-9]{36}$/.test(owner.title)) {
    throw new Error('Private browser readiness identity is invalid');
  }
  const state = { stage: 0, window: '', armed: false };
  const search = ['search', '--all', '--onlyvisible', '--pid', String(owner.pid), '--name', `^${owner.title}`];
  for (let attempt = 0; attempt < 100; attempt++) {
    owner.assertCurrent();
    if (state.stage === 5) {
      if (owner.ready()) state.stage++;
      else await pauseOwnedBrowser(owner);
      continue;
    }

    let output: string;
    try {
      output = await owner.execute(ownedWindowCommand(state.stage, state.window, search));
    } catch {
      owner.assertCurrent();
      if (state.armed) throw new Error('Private browser final ownership check failed');
      state.stage = 0;
      await pauseOwnedBrowser(owner);
      continue;
    }

    owner.assertCurrent();
    const outcome = advanceOwnedBrowser(owner, state, output.trim());
    if (outcome === 'ready') return state.window;
    if (outcome === 'pause') await pauseOwnedBrowser(owner);
  }
  throw new Error('Private browser readiness timed out');
}

async function pauseOwnedBrowser(owner: OwnedBrowserInputReadiness): Promise<void> {
  await owner.pause();
  owner.assertCurrent();
}

function advanceOwnedBrowser(owner: OwnedBrowserInputReadiness, state: { stage: number; window: string; armed: boolean },
  value: string): 'continue' | 'pause' | 'ready' {
  switch (state.stage) {
    case 0:
      if (!/^[1-9]\d*$/.test(value)) return 'pause';
      state.window = value;
      break;
    case 1:
    case 7:
      if (value !== String(owner.pid)) throw new Error('Private browser window owner changed');
      break;
    case 2:
    case 8:
      if (!value.startsWith(owner.title)) throw new Error('Private browser window title changed');
      if (state.stage === 2) {
        owner.retainOwnedWindow(state.window);
        owner.assertCurrent();
      }
      break;
    case 4:
      if (value !== state.window) {
        state.stage = 3;
        return 'pause';
      }
      owner.arm();
      owner.assertCurrent();
      state.armed = true;
      break;
    case 6:
      if (value !== state.window) throw new Error('Private browser visible window changed');
      break;
    case 9:
      if (value !== state.window || !owner.ready()) throw new Error('Private browser final focus changed');
      owner.assertCurrent();
      return 'ready';
  }
  state.stage++;
  return 'continue';
}

function ownedWindowCommand(stage: number, window: string, search: readonly string[]): readonly string[] {
  if (stage === 0 || stage === 6) return search;
  if (stage === 1 || stage === 7) return ['getwindowpid', window];
  if (stage === 2 || stage === 8) return ['getwindowname', window];
  if (stage === 3) return ['windowfocus', '--sync', window];
  return ['getwindowfocus'];
}
