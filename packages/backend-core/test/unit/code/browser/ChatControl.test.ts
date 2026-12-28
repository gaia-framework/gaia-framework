import assert from 'node:assert/strict';
import { BrowserHub } from '../../../../src/infrastructure/code/browser/BrowserHub.js';
import { ChatControl } from '../../../../src/infrastructure/code/browser/chat/ChatControl.js';
import type { BrowserDriver } from '../../../../src/infrastructure/code/browser/Protocol.js';
import type { Access } from '../../../../src/infrastructure/code/browser/targets/Targets.js';
import { CodeError } from '../../../../src/modules/code/domain/Session.js';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function fixture() {
  const shutdown = new AbortController();
  const stop = new AbortController();
  const hub = new BrowserHub(shutdown.signal, async () => []);
  const counts = { directories: 0, connections: 0, reads: 0, closes: 0 };
  const driver: BrowserDriver = {
    actions: ['click'],
    async perform() {
      counts.reads++;
      return { width: 640, height: 480, address: 'https://example.org' };
    },
    async close() {
      counts.closes++;
    },
  };
  const desktop = {
    async directory() {
      const id = 'tab-' + ++counts.directories;
      return [{ id, title: 'Calendar', site: 'https://example.org' }];
    },
    async fromChat() {
      counts.connections++;
      return driver;
    },
  };
  const access = {
    desktop,
    key: 'paired',
    task: { id: 'task' },
    grant: { interactive: true, agentDebug: true },
    async verify() {},
  } as unknown as Access;
  const chat = new ChatControl(hub, access, { list: true });
  const current = () => hub.active(access.task.id, access.key);
  return { shutdown, stop, hub, chat, current, access, desktop, driver, counts };
}

describe('One-turn Chrome control', () => {
  it('keeps a list-only request read-only even when the model requests a valid tab', async () => {
    const { shutdown, stop, hub, access, counts } = fixture();
    const chat = new ChatControl(hub, access, { list: true, directoryOnly: true });
    try {
      await chat.start(stop.signal);
      const { tabs, available } = await chat.read();
      assert.deepEqual(available, ['read']);
      await assert.rejects(chat.choose(tabs[0].id), { status: 403 });
      assert.equal(counts.connections, 0);
      assert.equal(counts.directories, 1);
    } finally {
      chat.close();
      shutdown.abort();
    }
  });

  it('closes a delayed selection even if the model turn ends before the driver opens', async () => {
    const { shutdown, stop, chat, desktop, driver, counts, current } = fixture();
    const started = gate();
    const open = gate();
    desktop.fromChat = async () => {
      started.release();
      await open.promise;
      return driver;
    };
    try {
      await chat.start(stop.signal);
      const selection = chat.choose('tab-1');
      await started.promise;
      chat.close();
      open.release();
      await assert.rejects(selection, { name: 'AbortError' });
      assert.equal(current(), undefined);
      assert.equal(counts.closes, 1);
      assert.equal(counts.reads, 0);
      await assert.rejects(chat.read(), { status: 409 });
    } finally {
      shutdown.abort();
    }
  });

  it('releases the desktop immediately when Stop arrives during the first frame', async () => {
    const { shutdown, stop, chat, driver, counts, current } = fixture();
    const pending = gate();
    const read = gate();
    driver.perform = async () => {
      pending.release();
      await read.promise;
      return { width: 640, height: 480, address: 'https://example.org' };
    };
    try {
      await chat.start(stop.signal);
      const selection = chat.choose('tab-1');
      await pending.promise;
      assert.ok(current());
      stop.abort();
      assert.equal(current(), undefined);
      assert.equal(counts.closes, 1);
      read.release();
      await assert.rejects(selection, { name: 'AbortError' });
      assert.equal(counts.closes, 1);
    } finally {
      shutdown.abort();
    }
  });

  it('rejects a direct handoff cancelled while transferring control', async () => {
    const { shutdown, stop, hub, access, driver, counts, current } = fixture();
    const direct = new ChatControl(hub, access, { site: 'example.org' });
    driver.control = (actor) => {
      if (actor === 'agent') stop.abort();
    };
    try {
      await assert.rejects(direct.start(stop.signal), { name: 'AbortError' });
      assert.equal(current(), undefined);
      assert.equal(counts.closes, 1);
    } finally {
      shutdown.abort();
    }
  });

  it('requires a fresh directory after an unsuccessful open and consumes exactly one selection', async () => {
    const { shutdown, stop, chat, desktop, counts, current } = fixture();
    const connect = desktop.fromChat;
    desktop.fromChat = async () => {
      throw new CodeError(409, 'Tab expired');
    };
    try {
      await chat.start(stop.signal);
      await assert.rejects(chat.choose('tab-1'), { status: 409 });
      desktop.fromChat = connect;
      await assert.rejects(chat.choose('tab-1'), { status: 409 });
      assert.equal(counts.connections, 0);
      const directory = await chat.read();
      assert.equal(directory.tabs[0].id, 'tab-2');
      await assert.rejects(chat.choose('tab-1'), { status: 409 });
      const session = await chat.choose('tab-2');
      assert.equal(session.delegated, true);
      await assert.rejects(chat.read(), { status: 409 });
      await assert.rejects(chat.choose('tab-2'), { status: 409 });
      assert.equal(counts.connections, 1);
      chat.close();
      chat.close();
      assert.equal(session.delegated, false);
      assert.equal(current(), undefined);
      assert.equal(counts.closes, 1);
    } finally {
      shutdown.abort();
    }
  });

  it('revalidates access before exposing directory results or selecting a cached tab', async () => {
    const { shutdown, stop, chat, desktop, access, counts } = fixture();
    const deny = async () => {
      throw new CodeError(403, 'Pairing ended');
    };
    const read = desktop.directory;
    desktop.directory = async () => {
      access.verify = deny;
      return read();
    };
    try {
      await assert.rejects(chat.start(stop.signal), { status: 403 });
      await assert.rejects(chat.read(), { status: 403 });
      await assert.rejects(chat.choose('tab-1'), { status: 403 });
      assert.equal(counts.connections, 0);
    } finally {
      shutdown.abort();
    }
  });
});
