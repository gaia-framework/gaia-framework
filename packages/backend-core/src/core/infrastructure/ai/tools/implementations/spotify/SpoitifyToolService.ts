import { injectable, inject } from 'inversify';
import { OAuthRefreshInProgressError, OAuthRefreshRejectedError, OAuthTokenStore, OAuthTempStateStore } from '../../../../../../shared/interfaces/OauthTokenStore.js';
import { ConfigService } from '@gaia-framework/config';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import CoreTypes from '../../../../di/types.js';
import { LoggerService } from '../../../../../../index.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import { NotificationAppService } from '../../../../../../shared/application/services/notifications/NotificationAppService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

const playlistItem = z.object({
  id: z.string().nullable(),
  name: z.string(),
  artists: z.array(z.object({ name: z.string() })).optional(),
  album: z.object({ name: z.string() }).optional(),
  external_urls: z.object({ spotify: z.string().optional() }).optional(),
  preview_url: z.string().nullable().optional(),
  duration_ms: z.number().optional(),
}).nullable();

const playlistPage = z.object({
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  next: z.string().nullable(),
  items: z.array(z.union([z.object({ item: playlistItem }), z.object({ track: playlistItem })])),
});

const playlistMetadata = z.object({
  snapshot_id: z.string().min(1),
  items: z.object({}).optional(),
  tracks: z.object({}).optional(),
});

@injectable()
export class SpotifyToolService {
  constructor(
    @inject(SharedTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(SharedTypes.OAuthTokenStore) private readonly tokenStore: OAuthTokenStore,
    @inject(CoreTypes.LoggerService) private readonly loggerSerivce: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(SharedTypes.NotificationAppService) private readonly notificationAppService: NotificationAppService,
  ) { }

  async generateAuthorizationUrl(userId: string, postConnectRedirectUri?: string, txnId?: string): Promise<{ url: string }> {
    const clientId = this.configService.getString('integrations.spotify.oauth.clientId');
    const redirectUri = this.configService.getString('integrations.spotify.oauth.redirectUri');
    const scopes = this.configService.getStringArray('integrations.spotify.oauth.scopes').map(scope => scope.trim()).join(" ");

    const state = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, state, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      redirectUri: postConnectRedirectUri,
      txnId,
      type: "oauth"
    });
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: scopes,
      state,
      show_dialog: "true"
    });

    return { url: `https://accounts.spotify.com/authorize?${params.toString()}` };
  }

  async removeSpotifyIntegration(userId: string, accountUsername?: string): Promise<void> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    if (!tokens || tokens.length === 0) {
      return;
    }

    if (accountUsername) {
      const token = tokens.find(t => t.providerAccountUsername === accountUsername);
      if (token && token.providerAccountId) {
        await this.tokenStore.deleteTokens(userId, 'spotify', token.providerAccountId);
      }
    } else {
      for (const token of tokens) {
        if (token.providerAccountId) {
          await this.tokenStore.deleteTokens(userId, 'spotify', token.providerAccountId);
        }
      }
    }
  }

  async listSpotifyIntegrations(userId: string): Promise<{ provider: string, accountId: string, accountUsername: string, connectedAt: Date }[]> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    return tokens.map(t => ({
      provider: t.provider,
      accountId: t.providerAccountId,
      accountUsername: t.providerAccountUsername,
      connectedAt: t.createdAt,
    }));
  }

  async resolvePlaylistAccount(userId: string, accountId?: string): Promise<string> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    const token = accountId === undefined
      ? tokens.find(candidate => candidate.isPrimary) ?? (tokens.length === 1 ? tokens[0] : undefined)
      : tokens.find(candidate => candidate.providerAccountId === accountId);

    if (accountId === undefined && tokens.length > 1 && !token) {
      throw new AppError(409, 'Choose a Spotify account or set a primary account in Integrations.');
    }

    if (!token?.providerAccountId || token.metadata?.reconnectRequired === true) {
      throw new AppError(403, 'The selected Spotify account is unavailable.');
    }

    return token.providerAccountId;
  }

  async refreshSpotifyAccessToken(userId: string, accountId?: string): Promise<void> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    const token = accountId === undefined
      ? tokens?.find(candidate => candidate.isPrimary) ?? tokens?.[0]
      : tokens?.find(candidate => candidate.providerAccountId === accountId);
    if (!token || !token.refreshToken) {
      throw new Error('No Spotify refresh token found for user');
    }

    const clientId = this.configService.getString('integrations.spotify.oauth.clientId');
    const clientSecret = this.configService.getString('integrations.spotify.oauth.clientSecret');

    await this.tokenStore.refreshCredential(token, async current => {
      if (!current.refreshToken) throw new Error('No Spotify refresh token found for user');
      const params = new URLSearchParams();
      params.append('grant_type', 'refresh_token');
      params.append('refresh_token', current.refreshToken);
      const response = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
        },
        body: params.toString(),
      });
      if (response.status === 400 || response.status === 401) {
        throw new OAuthRefreshRejectedError('provider_rejected_refresh');
      }
      if (!response.ok) throw new Error('Spotify refresh provider is temporarily unavailable');
      const data: any = await response.json();
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || current.refreshToken,
        expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
        scopes: data.scope ? data.scope.split(' ') : current.scopes,
      };
    });
  }

  async getValidSpotifyAccessToken(userId: string, accountId?: string): Promise<string> {
    let tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    const token = tokens?.find(t => accountId === undefined ? t.isPrimary : t.providerAccountId === accountId);
    if (!token) {
      throw new Error(accountId === undefined
        ? 'No primary Spotify integration set. Please set a primary Spotify account in your integrations settings.'
        : 'The selected Spotify account is unavailable.');
    }

    if (accountId !== undefined && token.metadata?.reconnectRequired === true) {
      throw new AppError(403, 'The selected Spotify account is unavailable.');
    }

    if (token.expiresAt && token.expiresAt < new Date()) {
      if (!token.refreshToken) {
        const marked = await this.tokenStore.markReconnectRequired(token, 'no_refresh_token');
        if (marked) {
          await this.createReconnectRequiredNotificationBestEffort(userId, marked, 'no_refresh_token');
        }
        throw new Error('Spotify access token expired and no refresh token is available. Please reconnect your account.');
      }
      try {
        await this.refreshSpotifyAccessToken(userId, token.providerAccountId);
      } catch (e: any) {
        if (e instanceof OAuthRefreshInProgressError) {
          throw e;
        }
        if (e instanceof OAuthRefreshRejectedError) {
          if (e.notificationOwner) {
            await this.createReconnectRequiredNotificationBestEffort(userId, e.credential ?? token, 'refresh_failed');
          }
          throw new Error('Spotify access token expired and was rejected. Please reconnect your account.', { cause: e });
        }
        this.loggerSerivce.warn('[SpotifyToolService] Access token refresh failed temporarily');
        throw new Error('Spotify access token refresh is temporarily unavailable. Please try again.', { cause: e });
      }

      // Re-fetch tokens after refresh
      tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
      const refreshedToken = tokens?.find(t => t.providerAccountId === token.providerAccountId);
      if (!refreshedToken) throw new Error('No primary Spotify token found for user after refresh');
      if (!refreshedToken.accessToken) throw new Error('No access token found for primary Spotify token after refresh');

      return refreshedToken.accessToken;
    }

    if (!token.accessToken) {
      throw new Error('No access token found for primary Spotify token');
    }

    return token.accessToken;
  }

  private async createReconnectRequiredNotificationBestEffort(
    userId: string,
    token: { providerAccountId: string; providerAccountUsername: string },
    reason: 'refresh_failed' | 'no_refresh_token',
  ): Promise<void> {
    try {
      await this.notificationAppService.createNotification({
        userId,
        type: 'integration.reconnect_required',
        title: 'Spotify reconnection required',
        preview: `Your Spotify integration (${token.providerAccountUsername}) needs to be reconnected.`,
        priority: 'high',
        sourceType: 'integration',
        sourceId: token.providerAccountId,
        metadata: {
          provider: 'spotify',
          providerAccountId: token.providerAccountId,
          providerAccountUsername: token.providerAccountUsername,
          reason,
        },
        action: {
          type: 'open_settings',
          href: '/#settings/integrations',
          label: 'Open integrations',
        },
      });
    } catch (error) {
      this.loggerSerivce.warn('[SpotifyToolService] Failed to create reconnect-required notification', {
        userId,
        providerAccountId: token.providerAccountId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async getUserPlaylists(userId: string, accountId?: string): Promise<any[]> {
    const selectedAccount = accountId ?? await this.resolvePlaylistAccount(userId);
    const accessToken = await this.getValidSpotifyAccessToken(userId, selectedAccount);
    const response = await fetch("https://api.spotify.com/v1/me/playlists", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to fetch playlists: ${error?.error?.status}, ${error?.error?.message}`);
    }
    const data: any = await response.json();

    return (data.items || []).map((pl: any) => ({
      id: pl.id,
      name: pl.name,
      description: pl.description,
      public: pl.public,
      tracksCount: pl.items?.total ?? pl.tracks?.total ?? null,
      url: pl.external_urls?.spotify,
      image: pl.images?.[0]?.url,
    }));
  }

  async createPlaylist(userId: string, name: string, description?: string, isPublic = false, accountId?: string): Promise<unknown> {
    const selectedAccount = accountId ?? await this.resolvePlaylistAccount(userId);
    const accessToken = await this.getValidSpotifyAccessToken(userId, selectedAccount);
    const response = await this.postPlaylistChange(
      accessToken, '/me/playlists', `/users/${encodeURIComponent(selectedAccount)}/playlists`,
      { name, description: description ?? '', public: isPublic },
    );

    try {
      const playlist = z.object({ id: z.string().min(1) }).passthrough().parse(await response.json());
      return {
        ...playlist,
        accessNote: 'The public field describes profile and search visibility. Anyone with the link can access the playlist until its owner chooses Make private in Spotify.',
      };
    } catch (cause) {
      throw new Error('Spotify accepted playlist creation but the receipt could not be read. Check the playlists before creating another.', { cause });
    }
  }

  private async postPlaylistChange(accessToken: string, path: string, legacyPath: string, body: object): Promise<Response> {
    const options: RequestInit = {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
    };

    let response: Response;
    try {
      response = await fetch('https://api.spotify.com/v1' + path, options);
      // Older apps may expose only the deprecated route. A missing route or an
      // unsupported method rejects the request before the change is applied.
      if (response.status === 404 || response.status === 405) {
        await response.body?.cancel();
        response = await fetch('https://api.spotify.com/v1' + legacyPath, options);
      }
    } catch (cause) {
      throw new Error('The Spotify write outcome is unknown. Check the playlist before issuing another write.', { cause });
    }

    if (!response.ok) {
      const detail = response.status >= 500 || response.status === 408
        ? 'Check the playlist before issuing another write.' : 'The request was rejected.';
      throw new Error(`Spotify playlist write failed (HTTP ${response.status}). ${detail}`);
    }

    return response;
  }

  async getPlaylistItems(userId: string, playlistId: string, accountId?: string, signal?: AbortSignal) {
    const selectedAccount = accountId ?? await this.resolvePlaylistAccount(userId);
    const accessToken = await this.getValidSpotifyAccessToken(userId, selectedAccount);
    const resource = new URL(`https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}`);
    const options: RequestInit = { headers: { Authorization: `Bearer ${accessToken}` }, redirect: 'error', signal };
    const snapshot = await this.readPlaylistMetadata(resource, options);
    const collection = snapshot.tracks && !snapshot.items ? 'tracks' : 'items';
    const endpoint = new URL(resource.href + '/' + collection);
    const visited = new Set<string>();
    const tracks = [];
    let url: URL | null = endpoint;
    let total: number | undefined;
    let received = 0;

    while (url) {
      if (url.origin !== endpoint.origin || url.pathname !== endpoint.pathname || url.username || url.password || visited.has(url.href)) {
        throw new Error('Spotify returned an invalid playlist continuation.');
      }

      visited.add(url.href);
      const response = await fetch(url, options);

      if (!response.ok) throw new Error(`Spotify playlist read failed (HTTP ${response.status}).`);

      const parsed = playlistPage.safeParse(await response.json());
      if (!parsed.success) throw new Error('Spotify returned a malformed playlist page.');

      const page = parsed.data;
      if ((total !== undefined && total !== page.total) || page.offset !== received) {
        throw new Error('Spotify returned an incomplete or changing playlist.');
      }

      total = page.total;
      received += page.items.length;
      for (const item of page.items) {
        const track = 'item' in item ? item.item : item.track;
        if (!track) continue; // Spotify may withhold unavailable tracks.

        tracks.push({
          id: track.id,
          name: track.name,
          artists: (track.artists ?? []).map((artist: { name: string }) => artist.name),
          album: track.album?.name,
          url: track.external_urls?.spotify,
          preview_url: track.preview_url,
          duration_ms: track.duration_ms,
        });
      }

      if (page.next && (page.items.length === 0 || received >= page.total)) {
        throw new Error('Spotify playlist pagination made no progress.');
      }

      url = page.next ? new URL(page.next) : null;
    }

    if (received !== total) throw new Error('Spotify playlist ended before all pages were received.');

    if (visited.size > 1) {
      const latest = await this.readPlaylistMetadata(resource, options);
      if (latest.snapshot_id !== snapshot.snapshot_id) {
        throw new Error('Spotify changed the playlist while its pages were being read.');
      }
    }

    return tracks;
  }

  private async readPlaylistMetadata(resource: URL, options: RequestInit) {
    const url = new URL(resource);
    url.searchParams.set('fields', 'snapshot_id,items(href),tracks(href)');

    const response = await fetch(url, options);
    if (!response.ok) throw new Error(`Spotify playlist metadata failed (HTTP ${response.status}).`);

    const result = playlistMetadata.safeParse(await response.json());
    if (!result.success) throw new Error('Spotify returned an invalid playlist snapshot.');

    return result.data;
  }

  async getPlaybackState(userId: string): Promise<any> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const response = await fetch("https://api.spotify.com/v1/me/player", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (response.status === 204) {
      throw new Error("Playback not available or active on any device.");
    }

    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to fetch playback state: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return await response.json();
  }

  async getAvailableDevices(userId: string): Promise<any[]> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const response = await fetch("https://api.spotify.com/v1/me/player/devices", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to fetch available devices: ${error?.error?.status}, ${error?.error?.message}`);
    }
    const data: any = await response.json();
    return data.devices || [];
  }

  async transferPlayback(userId: string, deviceId: string, play: boolean = false): Promise<string> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const response = await fetch("https://api.spotify.com/v1/me/player", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ device_ids: [deviceId], play })
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to transfer playback: ${error?.error?.status}, ${error?.error?.message}`);
    }

    return "Playback transferred successfully";
  }

  async getCurrentlyPlayingTrack(userId: string): Promise<any> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const response = await fetch("https://api.spotify.com/v1/me/player/currently-playing", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to fetch currently playing track: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return await response.json();
  }

  async startPlayback(userId: string, deviceId?: string, uris?: string[], contextUri?: string): Promise<string> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const body: any = {};

    // Only include one of uris or contextUri
    if (uris && uris.length > 0 && !contextUri) {
      body.uris = uris;
    } else if (contextUri && (!uris || uris.length === 0)) {
      body.context_uri = contextUri;
    }
    // If both are provided, throw an error
    if (uris && uris.length > 0 && contextUri) {
      throw new Error('Only one of either "context_uri" or "uris" can be specified.');
    }

    const params = deviceId ? `?device_id=${deviceId}` : "";
    const response = await fetch(`https://api.spotify.com/v1/me/player/play${params}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: Object.keys(body).length ? JSON.stringify(body) : undefined
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to start/resume playback: ${error?.error?.status}, ${error?.error?.message}`);
    }

    return "Playback started/resumed successfully";
  }

  async pausePlayback(userId: string, deviceId?: string): Promise<string> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const params = deviceId ? `?device_id=${deviceId}` : "";
    const response = await fetch(`https://api.spotify.com/v1/me/player/pause${params}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to pause playback: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return "Playback paused successfully";
  }

  async skipToNext(userId: string, deviceId?: string): Promise<string> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const params = deviceId ? `?device_id=${deviceId}` : "";
    const response = await fetch(`https://api.spotify.com/v1/me/player/next${params}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to skip to next track: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return "Skipped to next track successfully";
  }

  async skipToPrevious(userId: string, deviceId?: string): Promise<string> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const params = deviceId ? `?device_id=${deviceId}` : "";
    const response = await fetch(`https://api.spotify.com/v1/me/player/previous${params}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to skip to previous track: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return "Skipped to previous track successfully";
  }

  async setPlaybackVolume(userId: string, volumePercent: number, deviceId?: string): Promise<string> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const params = new URLSearchParams({ volume_percent: volumePercent.toString() });
    if (deviceId) params.append("device_id", deviceId);
    const response = await fetch(`https://api.spotify.com/v1/me/player/volume?${params.toString()}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to set playback volume: ${error?.error?.status}, ${error?.error?.message}`);
    }

    return "Playback volume set successfully";
  }

  async searchTracks(userId: string, query: string, limit = 5, accountId?: string): Promise<any[]> {
    const selectedAccount = accountId ?? await this.resolvePlaylistAccount(userId);
    const accessToken = await this.getValidSpotifyAccessToken(userId, selectedAccount);
    const params = new URLSearchParams({
      q: query,
      type: "track",
      limit: limit.toString()
    });
    const response = await fetch(`https://api.spotify.com/v1/search?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to search tracks: ${error?.error?.status}, ${error?.error?.message}`);
    }
    const data: any = await response.json();
    return (data.tracks?.items || []).map((track: any) => ({
      id: track.id,
      name: track.name,
      artists: track.artists.map((a: any) => a.name),
      uri: track.uri,
      album: track.album?.name,
      url: track.external_urls?.spotify,
      preview_url: track.preview_url,
    }));
  }

  async addTrackToPlaylist(userId: string, playlistId: string, trackUris: string[], position?: number, accountId?: string): Promise<string> {
    const selectedAccount = accountId ?? await this.resolvePlaylistAccount(userId);
    const accessToken = await this.getValidSpotifyAccessToken(userId, selectedAccount);
    const path = `/playlists/${encodeURIComponent(playlistId)}`;
    const response = await this.postPlaylistChange(accessToken, path + '/items', path + '/tracks', { uris: trackUris, position });

    await response.body?.cancel();
    return 'Track(s) added to playlist successfully';
  }

  async fetchUserInfo(accessToken: string): Promise<any> {
    const response = await fetch("https://api.spotify.com/v1/me", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to fetch Spotify user info: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return await response.json();
  }

  async exchangeCodeForToken(code: string, redirectUri: string): Promise<any> {
    const clientId = this.configService.getString("integrations.spotify.oauth.clientId");
    const clientSecret = this.configService.getString("integrations.spotify.oauth.clientSecret");

    const tokenResponse = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64"),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenResponse.ok) {
      const error: any = await tokenResponse.json();
      throw new Error(`Failed to exchange Spotify code for token: ${error?.error?.status}, ${error?.error?.message}`);
    }

    return await tokenResponse.json();
  }
}
