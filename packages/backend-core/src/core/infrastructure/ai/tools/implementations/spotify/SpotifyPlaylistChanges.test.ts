import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { OAuthTokenStore } from '../../../../../../shared/interfaces/OauthTokenStore.js';
import { SpotifyToolService } from './SpoitifyToolService.js';
import { SpotifyTool } from './SpotifyTool.js';

describe('Spotify playlist changes and track search', () => {
  const first = { providerAccountId: 'first', accessToken: 'first-token', isPrimary: false };
  const second = { providerAccountId: 'second', accessToken: 'second-token', isPrimary: false };
  const tokens = sinon.stub();
  const service = new SpotifyToolService({} as never, { findAllByUser: tokens } as unknown as OAuthTokenStore,
    {} as never, {} as never, {} as never);
  const tool = new SpotifyTool(service);
  let request: sinon.SinonStub;

  beforeEach(() => {
    tokens.reset();
    tokens.resolves([]);
    tokens.withArgs('owner', 'spotify').resolves([first]);
    request = sinon.stub(globalThis, 'fetch');
  });

  afterEach(() => sinon.restore());

  it('requests an unlisted playlist on the selected account and explains the remaining private-access step', async () => {
    const args = await tool.prepareArguments('create_playlist', { name: 'Private rehearsal', public: false }, 'owner');
    assert.deepEqual(args, { name: 'Private rehearsal', public: false, accountId: 'first' });

    tokens.withArgs('owner', 'spotify').resolves([first, { ...second, isPrimary: true }]);
    const spotifyUrl = 'https://open.spotify.com/playlist/new-playlist';
    request.resolves(Response.json({ id: 'new-playlist', public: false, external_urls: { spotify: spotifyUrl } }, { status: 201 }));

    const result = await tool.handle('create_playlist', args, 'owner');
    assert.equal(result.id, 'new-playlist');
    assert.equal(result.external_urls.spotify, spotifyUrl);
    assert.equal(result.public, false);
    assert.match(result.accessNote, /anyone with the link.*Make private in Spotify/i);
    sinon.assert.calledOnce(request);

    const [url, init] = request.firstCall.args;
    assert.equal(url, 'https://api.spotify.com/v1/me/playlists');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer first-token');
    assert.deepEqual(JSON.parse(init.body), { name: 'Private rehearsal', description: '', public: false });
  });

  it('preserves the reported publication setting even when Spotify returns a different value than requested', async () => {
    request.resolves(Response.json({ id: 'new-playlist', public: true }, { status: 201 }));

    const result = await tool.handle('create_playlist', { name: 'New playlist', public: false }, 'owner');

    assert.equal(JSON.parse(request.firstCall.args[1].body).public, false);
    assert.equal(result.public, true);
    assert.match(result.accessNote, /profile and search visibility/);
    sinon.assert.calledOnce(request);
  });

  it('searches the chosen account and returns the provider track URI', async () => {
    tokens.withArgs('owner', 'spotify').resolves([first, { ...second, isPrimary: true }]);
    const args = await tool.prepareArguments('search_tracks', { query: 'Artist & Song', accountId: 'first' }, 'owner');
    request.resolves(Response.json({ tracks: { items: [{ id: 'track', name: 'Song', artists: [{ name: 'Artist' }], uri: 'spotify:track:track' }] } }));

    const [track] = await tool.handle('search_tracks', args, 'owner');
    assert.equal(track.uri, 'spotify:track:track');
    const [url, init] = request.firstCall.args;
    assert.equal(new URL(url).searchParams.get('q'), 'Artist & Song');
    assert.equal(new URL(url).searchParams.get('limit'), '5');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer first-token');
  });

  it('adds the selected track URIs once and preserves insertion at position zero', async () => {
    const trackUris = ['spotify:track:chosen'];
    const args = await tool.prepareArguments('add_track_to_playlist', { playlistId: 'private', trackUris, position: 0 }, 'owner');
    assert.deepEqual(args, { playlistId: 'private', trackUris, position: 0, accountId: 'first' });
    request.resolves(Response.json({ snapshot_id: 'snapshot' }, { status: 201 }));

    assert.equal(await tool.handle('add_track_to_playlist', args, 'owner'), 'Track(s) added to playlist successfully');
    sinon.assert.calledOnce(request);
    const [url, init] = request.firstCall.args;
    assert.equal(url, 'https://api.spotify.com/v1/playlists/private/items');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer first-token');
    assert.deepEqual(JSON.parse(init.body), { uris: trackUris, position: 0 });
  });

  for (const name of ['create_playlist', 'search_tracks', 'add_track_to_playlist']) {
    it('binds the workflow to its explicit owned Spotify account for ' + name, async () => {
      tokens.withArgs('owner', 'spotify').resolves([first, { ...second, isPrimary: true }]);
      assert.deepEqual(await tool.resolveWorkflowAccount(name, 'owner', 'first'), { argument: 'accountId', id: 'first' });
      await assert.rejects(tool.resolveWorkflowAccount(name, 'owner', 'foreign'), { statusCode: 403 });
    });
    it('requires an explicit or primary account among multiple grants for ' + name, async () => {
      tokens.withArgs('owner', 'spotify').resolves([first, second]);
      await assert.rejects(tool.prepareArguments(name, {}, 'owner'), { statusCode: 409 });
      await assert.rejects(tool.prepareArguments(name, { accountId: 'foreign' }, 'owner'), { statusCode: 403 });

      tokens.withArgs('owner', 'spotify').resolves([first, { ...second, isPrimary: true }]);
      assert.deepEqual(await tool.prepareArguments(name, {}, 'owner'), { accountId: 'second' });
      sinon.assert.notCalled(request);
    });
  }

  it('refuses to write using a grant marked for reconnection after preparation', async () => {
    const args = await tool.prepareArguments('create_playlist', { name: 'Private' }, 'owner');
    tokens.withArgs('owner', 'spotify').resolves([{ ...first, metadata: { reconnectRequired: true } }]);

    await assert.rejects(tool.handle('create_playlist', args, 'owner'), { statusCode: 403 });
    sinon.assert.notCalled(request);
  });

  for (const status of [401, 403, 408, 429, 500, 503]) {
    it('does not replay a write after HTTP ' + status, async () => {
      request.resolves(new Response(null, { status }));
      await assert.rejects(service.addTrackToPlaylist('owner', 'private', ['spotify:track:chosen']), new RegExp('HTTP ' + status));
      sinon.assert.calledOnce(request);
    });
  }

  it('does not replay a POST after a connection closes without a response', async () => {
    request.rejects(new TypeError('Connection closed'));
    await assert.rejects(service.createPlaylist('owner', 'Private'), /outcome is unknown/);
    sinon.assert.calledOnce(request);
  });

  it('does not replay a successful creation when the receipt cannot be decoded', async () => {
    request.resolves(new Response('partial-json', { status: 201 }));
    await assert.rejects(service.createPlaylist('owner', 'Private'), /accepted playlist creation/);
    sinon.assert.calledOnce(request);
  });

  it('can use the legacy creation route after an explicit method rejection', async () => {
    request.onFirstCall().resolves(new Response(null, { status: 405 }));
    request.onSecondCall().resolves(Response.json({ id: 'private' }, { status: 201 }));

    await service.createPlaylist('owner', 'Private');

    assert.equal(request.callCount, 2);
    assert.equal(request.secondCall.args[0], 'https://api.spotify.com/v1/users/first/playlists');
    assert.deepEqual(request.secondCall.args[1], request.firstCall.args[1]);
    assert.equal(JSON.parse(request.secondCall.args[1].body).public, false);
  });

  it('can use the legacy collection after an explicit missing-route response', async () => {
    request.onFirstCall().resolves(new Response(null, { status: 404 }));
    request.onSecondCall().resolves(Response.json({ snapshot_id: 'added' }, { status: 201 }));

    await service.addTrackToPlaylist('owner', 'private', ['spotify:track:chosen']);

    assert.equal(request.callCount, 2);
    assert.equal(request.secondCall.args[0], 'https://api.spotify.com/v1/playlists/private/tracks');
    assert.deepEqual(request.secondCall.args[1], request.firstCall.args[1]);
  });
});
