import assert from 'node:assert/strict';
import sinon from 'sinon';
import { SpotifyToolService } from './SpoitifyToolService.js';
import { SpotifyTool } from './SpotifyTool.js';
import type { OAuthTokenStore } from '../../../../../../shared/interfaces/OauthTokenStore.js';

describe('Spotify playlist observations', () => {
  const endpoint = 'https://api.spotify.com/v1/playlists/list-1/items';
  const accounts = [
    { providerAccountId: 'first', accessToken: 'first-test-token', isPrimary: true },
    { providerAccountId: 'second', accessToken: 'second-test-token', isPrimary: false },
  ];
  const tokens = sinon.stub();
  const pages = sinon.stub();
  const metadata = sinon.stub();
  const service = new SpotifyToolService({} as never, { findAllByUser: tokens } as unknown as OAuthTokenStore,
    {} as never, {} as never, {} as never);

  beforeEach(() => {
    tokens.reset();
    tokens.withArgs('owner', 'spotify').resolves(accounts.map(account => ({ ...account })));
    tokens.resolves([]);
    pages.reset();
    metadata.reset();
    metadata.resolves({ snapshot_id: 'version-1', items: {} });
    sinon.stub(globalThis, 'fetch').callsFake(async (input, init) => {
      if (new URL(String(input)).searchParams.has('fields')) {
        return Response.json(await metadata(input, init));
      }

      return pages(input, init);
    });
  });

  afterEach(() => sinon.restore());

  function item(id: number) {
    return { item: { id: String(id), name: 'Track ' + id, artists: [{ name: 'Artist' }], album: { name: 'Album' } } };
  }

  it('binds the original account and follows 40 complete pages in the original order', async () => {
    const tool = new SpotifyTool(service);
    const args = await tool.prepareArguments('get_playlist_items', { playlistId: 'list-1' }, 'owner');
    assert.deepEqual(args, { playlistId: 'list-1', accountId: 'first' });

    tokens.withArgs('owner', 'spotify').resolves(accounts.map(account => ({ ...account, isPrimary: !account.isPrimary })));
    pages.callsFake(async (input, init) => {
      const offset = Number(new URL(String(input)).searchParams.get('offset') ?? 0);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer first-test-token');

      return Response.json({
        items: Array.from({ length: 50 }, (_, index) => item(offset + index)),
        offset, total: 2000,
        next: offset + 50 < 2000 ? endpoint + '?offset=' + (offset + 50) : null,
      });
    });

    const tracks = await tool.handle('get_playlist_items', args, 'owner');
    assert.equal(pages.callCount, 40);
    assert.equal(metadata.callCount, 2);
    assert.equal(tracks.length, 2000);
    assert.equal(tracks[1999].id, '1999');
    assert.deepEqual(tracks[0].artists, ['Artist']);
  });

  it('rejects an unlinked or foreign account before fetching its playlist', async () => {
    await assert.rejects(service.getPlaylistItems('other', 'list-1', 'first'), /account is unavailable/);
    assert.equal(pages.callCount, 0);
    assert.equal(metadata.callCount, 0);
  });

  it('binds a single connected account even when no primary has been selected', async () => {
    tokens.withArgs('owner', 'spotify').resolves([{ ...accounts[0], isPrimary: false }]);

    assert.equal(await service.resolvePlaylistAccount('owner'), 'first');
    pages.resolves(Response.json({ items: [{ id: 'list-1', name: 'Songs', items: { total: 2 } }] }));

    const tool = new SpotifyTool(service);
    const args = await tool.prepareArguments('get_user_playlists', {}, 'owner');
    assert.deepEqual(args, { accountId: 'first' });
    const playlists = await tool.handle('get_user_playlists', args, 'owner');
    assert.equal(playlists[0].tracksCount, 2);
    assert.equal(new Headers(pages.firstCall.args[1].headers).get('authorization'), 'Bearer first-test-token');
  });

  it('requires an explicit choice when multiple accounts have no primary', async () => {
    tokens.withArgs('owner', 'spotify').resolves(accounts.map(account => ({ ...account, isPrimary: false })));

    await assert.rejects(service.resolvePlaylistAccount('owner'), { statusCode: 409 });
    assert.equal(await service.resolvePlaylistAccount('owner', 'second'), 'second');
  });

  it('requires a new connection when the bound grant is marked for reconnection', async () => {
    tokens.withArgs('owner', 'spotify').resolves([{ ...accounts[0], metadata: { reconnectRequired: true } }]);

    await assert.rejects(service.resolvePlaylistAccount('owner', 'first'), { statusCode: 403 });
    assert.equal(pages.callCount, 0);
  });

  for (const [name, next] of [['truncated', null], ['repeated', endpoint], ['foreign origin', 'https://other.invalid/next']] as const) {
    it('rejects a ' + name + ' continuation without publishing partial results', async () => {
      pages.resolves(Response.json({ items: [item(1)], total: 2, offset: 0, next }));

      await assert.rejects(service.getPlaylistItems('owner', 'list-1', 'first'), /playlist/);
      assert.equal(pages.callCount, 1);
    });
  }

  it('propagates cancellation and a provider failure on the final page', async () => {
    const signal = new AbortController().signal;
    pages.onFirstCall().resolves(Response.json({ items: [item(1)], total: 2, offset: 0, next: endpoint + '?offset=1' }));
    pages.onSecondCall().resolves(new Response(null, { status: 429 }));

    await assert.rejects(service.getPlaylistItems('owner', 'list-1', 'first', signal), /429/);
    assert.equal(pages.secondCall.args[1]?.signal, signal);
  });

  it('rejects a reorder during pagination even when the total count is unchanged', async () => {
    metadata.onSecondCall().resolves({ snapshot_id: 'version-2', items: {} });
    pages.onFirstCall().resolves(Response.json({ items: [item(1)], total: 2, offset: 0, next: endpoint + '?offset=1' }));
    pages.onSecondCall().resolves(Response.json({ items: [item(2)], total: 2, offset: 1, next: null }));

    await assert.rejects(service.getPlaylistItems('owner', 'list-1'), /changed the playlist/);
  });

  it('supports the tracks collection returned for older Spotify apps', async () => {
    metadata.resolves({ snapshot_id: 'version-1', tracks: {} });
    pages.resolves(Response.json({ items: [{track: item(7).item}], total: 1, offset: 0, next: null }));

    const tracks = await service.getPlaylistItems('owner', 'list-1');
    assert.equal(new URL(String(pages.firstCall.args[0])).pathname, '/v1/playlists/list-1/tracks');
    assert.equal(tracks[0]?.id, '7');
  });
});
