import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { findPeople } from './DeskContacts.js';
import { findFiles, previewFiles } from './DeskFiles.js';
import { DeskHttp, docs, drive, gmail, graph, people } from './DeskHttp.js';

describe('Desk provider setup errors', () => {
  const http = new DeskHttp('fixture');
  const disabled = {
    error: {
      message: 'Provider text, project 12345 and a URL must not be displayed',
      details: [{ reason: 'SERVICE_DISABLED', metadata: { consumer: 'projects/12345' } }],
    },
  };
  const license = {
    error: { code: 'BadRequest', message: 'Tenant does not have a SPO license.', innerError: { requestId: 'private' } },
  };

  afterEach(() => sinon.restore());

  function rejection(status: number, code: string, message: string) {
    return (error: unknown) => {
      assert.ok(error instanceof ExternalProviderRejection);
      assert.deepEqual(error.toJSON(), { status, code, error: message, details: undefined });
      assert.equal(error.cause, undefined);

      return true;
    };
  }

  it('identifies a disabled People API during contact search without exposing project details', async () => {
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json(disabled, { status: 403 }));
    await assert.rejects(findPeople(http, true, 'Ada'), rejection(403, 'desk_google_people_disabled',
      'Ask your GAIA administrator to enable the People API in Google Cloud, then try again.'));
    assert.equal(fetch.callCount, 1);
  });

  it('identifies a disabled Docs API when previewing an edit after Drive access succeeds', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({
      id: 'file', name: 'Example', version: '2', mimeType: 'application/vnd.google-apps.document',
      shared: false, ownedByMe: true, trashed: false, isAppAuthorized: true,
    }));
    fetch.onSecondCall().resolves(Response.json(disabled, { status: 403 }));
    await assert.rejects(previewFiles(http, {
      token: 'fixture', sender: 'owner@example.test',
      input: { kind: 'edit', provider: 'google', title: 'Example', resourceId: 'file', version: '2', body: 'Draft' },
    }), rejection(403, 'desk_google_docs_disabled',
      'Ask your GAIA administrator to enable the Google Docs API in Google Cloud, then try again.'));
    assert.equal(fetch.callCount, 2);
  });

  it('recognizes a missing OneDrive license without disclosing the tenant or request ID', async () => {
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json(license, { status: 400 }));
    await assert.rejects(findFiles(http, false, ''), rejection(400, 'desk_onedrive_license_required',
      'Choose a Microsoft account with OneDrive access or ask your administrator for a SharePoint Online license.'));
    assert.equal(fetch.callCount, 1);
  });

  it('distinguishes Gmail read limits from access denials without retrying or exposing provider details', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    for (const reason of ['userRateLimitExceeded', 'rateLimitExceeded', 'dailyLimitExceeded']) {
      const error = { errors: [{ domain: 'usageLimits', reason }], message: 'Private provider details' };
      fetch.resolves(Response.json({ error }, { status: 403 }));
      await assert.rejects(http.json(gmail + '/messages'), rejection(429, 'desk_rejected', 'The provider refused the operation.'));
    }
    assert.equal(fetch.callCount, 3);
  });

  it('leaves unrelated denials and write rejections generic and never retries a write', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    const limit = { domain: 'usageLimits', reason: 'userRateLimitExceeded' };
    const cases = [
      [gmail + '/messages', 'GET', 403, { error: { errors: [limit, { reason: 'domainPolicy' }] } }],
      [gmail + '/messages', 'GET', 403, { error: { errors: [] } }],
      [gmail + '/messages/send', 'POST', 403, { error: { errors: [limit] } }],
      [graph + '/messages', 'GET', 403, { error: { errors: [limit] } }],
      [graph + '/contacts', 'GET', 400, license],
      [graph + '/drive/root/children', 'GET', 400, { error: { code: 'BadRequest', message: 'Other failure' } }],
      [drive, 'GET', 403, disabled],
      [people + ':createContact', 'POST', 403, disabled],
      [docs + '/file', 'GET', 403, { error: { details: [{ reason: 'IAM_PERMISSION_DENIED' }] } }],
    ] as const;
    for (const [url, method, status, content] of cases) {
      fetch.resolves(Response.json(content, { status }));
      await assert.rejects(http.json(url, method), rejection(status, 'desk_rejected', 'The provider refused the operation.'));
    }
    assert.equal(fetch.callCount, cases.length);
  });

  it('discards malformed or oversized diagnostic bodies and keeps the original refusal', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    for (const body of ['not JSON', ' '.repeat(20_000) + JSON.stringify(disabled)]) {
      fetch.resolves(new Response(body, { status: 403 }));
      await assert.rejects(http.json(docs + '/file'), rejection(403, 'desk_rejected', 'The provider refused the operation.'));
    }
  });
});
