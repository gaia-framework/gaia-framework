import { approvedExtensions } from '../../../../src/modules/code/domain/Extensions.js';
import { accessPolicy, checkPrincipal, checkRecentLogin } from '../../../../src/modules/code/domain/CodeAccess.js';
import { approvedRoutines } from '../../../../src/modules/code/domain/Routine.js';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Journal, digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { project } from '../../../../src/modules/code/domain/Session.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Session Access', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;
  let conversationHost: typeof session.conversationHost;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row, conversationHost } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('only lets the owner revoke explicit session grants at the current version', () => {
    row.permissions = { debug: true, autoApprove: true };
    row.autoApprovalScope = ['code_workspace'];
    const host = conversationHost();
    try {
      const { version } = host.read('alice', row.id);
      const revoke = { version, permissions: { debug: false, autoApprove: false } };
      assert.throws(() => host.revokePermissions('bob', row.id, revoke));
      assert.throws(() => host.revokePermissions('alice', row.id, { ...revoke, version: version - 1 }));
      assert.throws(() => host.revokePermissions('alice', row.id, { version, permissions: row.permissions }));
      const before = project(host.read('alice', row.id), true);
      assert.deepEqual(before.permissions, row.permissions);
      assert.equal('autoApprovalScope' in before, false);
      const updated = host.revokePermissions('alice', row.id, revoke);
      assert.ok(updated.version > version);
      assert.equal(updated.permissions, undefined);
      const persisted = host.read('alice', row.id);
      assert.equal(persisted.permissions, undefined);
      assert.equal(persisted.autoApprovalScope, undefined);
      assert.throws(() => host.revokePermissions('alice', row.id, revoke));
    } finally {
      host.journal.close();
    }
  });

  it('binds extension and routine approvals to grants, image digests and prerequisites', () => {
    const grant = {
      id: 'demo',
      name: 'Demo',
      interactive: true,
      users: ['alice'],
      branch: 'main',
      test: 'node --test',
    };
    const extra = {
      id: 'browser',
      targetId: 'demo',
      name: 'Preview',
      image: 'browser@sha256:' + 'a'.repeat(64),
      command: 'node probe',
    };
    const first = { id: 'first', name: 'Verify', kind: 'checks' as const, targetId: 'demo' };
    const second = { ...first, id: 'second', requiresPassing: 'first' };
    const config = {
      directory: dir,
      image: 'test',
      model: 'test',
      targets: [grant],
      extensions: [extra],
      routines: [first, second],
    };
    const ext = () => approvedExtensions(config, 'alice', digest);
    const catalog = () => approvedRoutines(config, 'alice', ['test'], digest);
    const a = ext()[0].revision,
      b = catalog()[1].revision;
    const withBrowser = { ...config, extensions: [{ ...extra, sandbox: 'chromium' as const }] };
    const browser = approvedExtensions(withBrowser, 'alice', digest)[0];
    assert.equal(browser.sandbox, 'chromium');
    assert.notEqual(browser.revision, a);
    assert.equal(
      a,
      digest(JSON.stringify([extra.id, extra.targetId, extra.image, extra.name, extra.command, grant])),
    );
    const invalid = { ...config, extensions: [{ ...extra, sandbox: 'invalid' }] };
    // @ts-expect-error Operator configuration can contain an unsupported profile at runtime.
    assert.throws(() => approvedExtensions(invalid, 'alice', digest), /Invalid sandbox/);
    grant.branch = 'develop';
    assert.notEqual(ext()[0].revision, a);
    assert.notEqual(catalog()[1].revision, b);
    assert.deepEqual(approvedExtensions(config, 'bob', digest), []);
    grant.interactive = false;
    assert.deepEqual(ext(), []);
    grant.interactive = true;
    extra.image = 'browser:latest';
    assert.throws(ext);
    second.requiresPassing = 'second';
    assert.throws(catalog);
  });

  it('enforces production roles, authentication strength, device TTL and recent approvals', () => {
    assert.throws(() => accessPolicy(undefined, true));
    const input = { deploymentId: 'qa', roles: ['owner'], minimumAssurance: 'elevated' as const };
    assert.throws(() => accessPolicy({ ...input, roles: [] }, true));
    assert.throws(() => accessPolicy({ ...input, accessSeconds: 7200 }, true));
    assert.throws(() => accessPolicy({ ...input, pairingSeconds: -1 }, true));
    const policy = accessPolicy(input, true);
    assert.throws(() => checkPrincipal(policy, 'owner', 'baseline'), {
      status: 403,
      reason: 'stronger_authentication',
    });
    const passkey = accessPolicy({ ...input, minimumAssurance: 'phishing_resistant' }, true);
    assert.throws(() => checkPrincipal(passkey, 'owner', 'elevated'), {
      status: 403,
      reason: 'phishing_resistant',
    });
    assert.throws(() => checkPrincipal(policy, 'admin', 'baseline'), {
      status: 403,
      message: 'Role cannot access Code',
    });
    checkPrincipal(policy, 'owner', 'phishing_resistant');
    const web = accessPolicy({ ...input, clients: ['gaia-web'] }, true);
    assert.throws(() => accessPolicy({ ...input, clients: [] }, true));
    assert.throws(() => checkPrincipal(web, 'owner', 'phishing_resistant', 'other'));
    assert.throws(() => checkPrincipal(web, 'owner', 'phishing_resistant'));
    checkPrincipal(web, 'owner', 'elevated', 'gaia-web');
    assert.throws(() => checkRecentLogin(policy, undefined), { status: 403, reason: 'recent_login' });
    assert.throws(() => checkRecentLogin(policy, new Date(NaN)), { status: 403, reason: 'recent_login' });
    assert.throws(() => checkRecentLogin(policy, new Date(0), 900000));
    checkRecentLogin(policy, new Date(10), 900000);
    const j = new Journal(dir);
    try {
      const start = Date.now();
      const pair = j.issue('alice', 'pair', 'policy', 'login', 15, new Date(10));
      j.checkPair(pair.token);
      const binding = j.credential(pair.token, 'pair');
      assert.equal(binding.session, 'login');
      const device = j.issue(
        'alice',
        'access',
        binding.authority,
        binding.session,
        3600,
        binding.authenticatedAt,
      );
      assert.throws(() =>
        checkRecentLogin(policy, j.credential(device.token, 'access').authenticatedAt, 900010),
      );
      assert.throws(() => j.checkPair(pair.token));
      assert.ok(
        Date.parse(pair.expiresAt) - start >= 15000 && Date.parse(pair.expiresAt) <= Date.now() + 15000,
      );
    } finally {
      j.close();
    }
  });

  it('consumes pairing codes once, revokes sessions, and excludes chat bindings from paired views', () => {
    const j = new Journal(dir);
    assert.throws(() => new Journal(dir), /exclusive Code coordinator/);
    try {
      const stale = j.issue('alice', 'pair');
      const fresh = j.issue('alice', 'pair');
      assert.throws(() => j.resolve(stale.token, 'pair'));
      assert.equal(j.resolve(fresh.token, 'pair'), 'alice');
      assert.throws(() => j.resolve(fresh.token, 'pair'));
      const device = j.issue('alice', 'access', 'session-v2').token;
      assert.equal(j.credential(device, 'access').authority, 'session-v2');
      assert.equal(j.activeDevice(digest(device)).authority, 'session-v2');
      const [item] = j.devices('alice');
      assert.ok(item && item.id !== device && item.id !== digest(device));
      assert.deepEqual(j.devices('bob'), []);
      assert.throws(() => j.disconnect('bob', item.id));
      j.disconnect('alice', item.id);
      assert.throws(() => j.activeDevice(digest(device)));
      assert.throws(() => j.resolve(device, 'access'));
      const token = j.issue('alice', 'access').token;
      assert.throws(() => j.resolve(token, 'pair'));
      j.revoke(token);
      assert.throws(() => j.resolve(token, 'access'));
      assert.equal(project(row, true).origin, undefined);
      assert.equal(project(row, false, true).origin, 'private');
    } finally {
      j.close();
    }
  });
});
