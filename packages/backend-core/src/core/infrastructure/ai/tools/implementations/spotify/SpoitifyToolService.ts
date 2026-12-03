import { injectable, inject } from 'inversify';
import { OAuthRefreshInProgressError, OAuthRefreshRejectedError, OAuthTokenStore, OAuthTempStateStore } from '../../../../../../shared/interfaces/OauthTokenStore.js';
import { ConfigService } from '@gaia-framework/config';
import { randomBytes } from 'node:crypto';
import CoreTypes from '../../../../di/types.js';
import { LoggerService } from '../../../../../../index.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import { NotificationAppService } from '../../../../../../shared/application/services/notifications/NotificationAppService.js';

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

  async listSpotifyIntegrations(userId: string): Promise<{ provider: string, accountUsername: string, connectedAt: Date }[]> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    return tokens.map(t => ({
      provider: t.provider,
      accountUsername: t.providerAccountUsername,
      connectedAt: t.createdAt,
    }));
  }

  async refreshSpotifyAccessToken(userId: string): Promise<void> {
    // Get the latest Spotify token for the user
    const tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    const token = tokens?.find(candidate => candidate.isPrimary) ?? tokens?.[0];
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

  async getValidSpotifyAccessToken(userId: string): Promise<string> {
    let tokens = await this.tokenStore.findAllByUser(userId, 'spotify');
    const token = tokens?.find(t => t.isPrimary);
    if (!token) {
      throw new Error('No primary Spotify integration set. Please set a primary Spotify account in your integrations settings.');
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
        await this.refreshSpotifyAccessToken(userId);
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
      const refreshedToken = tokens?.find(t => t.isPrimary);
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

  async getUserPlaylists(userId: string): Promise<any[]> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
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
      tracksCount: pl.tracks.total,
      url: pl.external_urls?.spotify,
      image: pl.images?.[0]?.url,
    }));
  }

  async createPlaylist(userId: string, name: string, description?: string, isPublic: boolean = false): Promise<any> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);

    const userResponse = await fetch("https://api.spotify.com/v1/me", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!userResponse.ok) {
      const error: any = await userResponse.json();
      throw new Error(`Failed to fetch user info for playlist creation: ${error?.error?.status}, ${error?.error?.message}`);
    }
    const userInfo: any = await userResponse.json();

    const createResponse = await fetch(`https://api.spotify.com/v1/users/${userInfo.id}/playlists`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        name,
        description: description || "",
        public: isPublic
      })
    });
    if (!createResponse.ok) {
      const error: any = await createResponse.json();
      throw new Error(`Failed to create playlist: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return await createResponse.json();
  }

  async getPlaylistItems(userId: string, playlistId: string): Promise<any[]> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const response = await fetch(`https://api.spotify.com/v1/playlists/${playlistId}/tracks`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to fetch playlist items: ${error?.error?.status}, ${error?.error?.message}`);
    }

    const data: any = await response.json();

    return (data.items || []).map((item: any) => {
      const track = item.track;
      return {
        id: track.id,
        name: track.name,
        artists: track.artists.map((a: any) => a.name),
        album: track.album?.name,
        url: track.external_urls?.spotify,
        preview_url: track.preview_url,
        duration_ms: track.duration_ms,
      };
    });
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

  async searchTracks(userId: string, query: string, limit: number = 5): Promise<any[]> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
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

  async addTrackToPlaylist(userId: string, playlistId: string, trackUris: string[], position?: number): Promise<string> {
    const accessToken = await this.getValidSpotifyAccessToken(userId);
    const body: any = { uris: trackUris };
    if (typeof position === "number") {
      body.position = position;
    }
    const response = await fetch(`https://api.spotify.com/v1/playlists/${playlistId}/tracks`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      const error: any = await response.json();
      throw new Error(`Failed to add track(s) to playlist: ${error?.error?.status}, ${error?.error?.message}`);
    }
    return "Track(s) added to playlist successfully";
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
