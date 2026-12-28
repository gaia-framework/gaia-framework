import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalRepository } from '../../../../src/infrastructure/code/workspace/LocalRepository.js';
import { CodeError } from '../../../../src/modules/code/domain/Session.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Browser Errors', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('returns only recognized browser errors for authorized Local Agent debugger requests', async () => {
    const local = { handle: 'test', label: 'QA', deviceId: 'test', keyFile: join(dir, 'key'), revision: '1' };
    writeFileSync(local.keyFile, Buffer.alloc(32));
    let browserFailure = 'browser_capture_unavailable';
    let revokeOnReply = false;
    let authorized = true;
    const service = {
      async invoke() {
        if (revokeOnReply) authorized = false;
        return { accepted: false, browserFailure, message: 'Private screen text' };
      },
    } as unknown as ConstructorParameters<typeof LocalRepository>[2];
    const repository = new LocalRepository(row, local, service, () => {
      if (!authorized) throw new CodeError(403, 'Revoked');
    });
    const capture = () => repository.debug('qa', { action: 'capture' });
    await assert.rejects(capture(), {
      status: 503,
      reason: browserFailure,
      message: 'The browser view is unavailable. Refresh the view before continuing.',
    });
    await assert.rejects(repository.location(), { status: 409 });
    browserFailure = 'Private screen text';
    await assert.rejects(capture(), { status: 409, message: /^Local Agent declined/ });
    browserFailure = 'browser_input_unconfirmed';
    revokeOnReply = true;
    await assert.rejects(capture(), { status: 403, message: 'Revoked' });
  });
});
