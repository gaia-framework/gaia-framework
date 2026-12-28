import { requireCode } from '../../../../modules/code/domain/Session.js';
import type { BrowserHub } from '../BrowserHub.js';
import type { chromeSelector, TabInfo } from './ChatTabs.js';
import type { Access } from '../targets/Targets.js';

// Created only from a paired, direct foreground request. A directory is
// scoped to one run, never shared with subagents or taken from history.
export class ChatControl {
  private readonly lifetime = new AbortController();
  private signal?: AbortSignal;
  private tabs?: TabInfo[];
  private selected = false;

  constructor(
    private readonly hub: BrowserHub,
    private readonly access: Access,
    private readonly selector: NonNullable<ReturnType<typeof chromeSelector>>,
  ) {}

  get directoryOnly() {
    return 'directoryOnly' in this.selector && this.selector.directoryOnly === true;
  }

  async start(signal: AbortSignal) {
    requireCode(!this.signal, 'Chrome request already started.', 409);
    this.signal = AbortSignal.any([this.lifetime.signal, signal]);
    this.signal.throwIfAborted();
    if (!('list' in this.selector)) return this.hub.fromChat(this.access, this.selector, this.signal);
    await this.read();
  }

  close() {
    this.lifetime.abort();
    this.tabs = undefined;
  }

  private async verifySelection() {
    const signal = this.signal;
    requireCode(signal && !signal.aborted && 'list' in this.selector, 'Tab selection has ended.', 409);
    await this.access.verify();
    signal.throwIfAborted();
    requireCode(!this.selected, 'Tab selection has ended.', 409);
    return signal;
  }

  async read() {
    const signal = await this.verifySelection();
    if (!this.tabs) {
      const desktop = this.access.desktop;
      requireCode(desktop, 'Chrome access is unavailable.', 403);
      const tabs = await desktop.directory(this.access, signal);
      await this.verifySelection();
      this.tabs = tabs;
    }
    return { tabs: this.tabs, available: this.directoryOnly ? ['read'] : ['read', 'selectTab'] };
  }

  async choose(token: string) {
    const signal = await this.verifySelection();
    requireCode(!this.directoryOnly, 'This request only allows listing Chrome tabs.', 403);
    requireCode(
      this.tabs?.some((tab) => tab.id === token),
      'Choose a tab returned by the current request.',
      409,
    );
    this.selected = true;
    this.tabs = undefined;
    try {
      return await this.hub.fromChat(this.access, { token }, signal);
    } catch (error) {
      // Tokens are single use. A retry requires an explicit read and a new
      // choice. Never repeat a browser command after a failed connection.
      this.selected = false;
      throw error;
    }
  }
}
