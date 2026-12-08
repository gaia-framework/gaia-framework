import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { spotifyToolSchemas } from "./schemas.js";
import { SpotifyToolService } from "./SpoitifyToolService.js";

const accountBoundFunctions = new Set([
  'get_user_playlists', 'get_playlist_items', 'create_playlist', 'search_tracks', 'add_track_to_playlist',
]);

@injectable()
export class SpotifyTool extends BaseTool {
  id: string = "spotify";
  description: string = "Spotify tool";

  constructor(
    @inject(CoreTypes.SpotifyToolService) private readonly spotifyToolService: SpotifyToolService
  ) {
    super();
  }

  async prepareArguments(functionName: string, args: unknown, userId: string): Promise<unknown> {
    if (!accountBoundFunctions.has(functionName)) return args;
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected Spotify playlist arguments.');

    const input = args as Record<string, unknown>;
    if (input.accountId !== undefined && typeof input.accountId !== 'string') throw new Error('Invalid Spotify account.');

    return { ...input, accountId: await this.spotifyToolService.resolvePlaylistAccount(userId, input.accountId) };
  }

  workflowAccountSource(name: string) {
    return accountBoundFunctions.has(name) ? 'spotify-account' as const : undefined;
  }

  async resolveWorkflowAccount(functionName: string, userId: string, accountId: string) {
    if (!accountBoundFunctions.has(functionName)) return undefined;
    return { argument: 'accountId', id: await this.spotifyToolService.resolvePlaylistAccount(userId, accountId) };
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: spotifyToolSchemas.generate_spotify_authorization_url,
        handler: (_args: any, userId: string) => this.spotifyToolService.generateAuthorizationUrl(userId),
      },
      {
        schema: spotifyToolSchemas.remove_spotify_integration,
        handler: (args: any, userId: string) => this.spotifyToolService.removeSpotifyIntegration(userId, args.accountUsername),
      },
      {
        schema: spotifyToolSchemas.list_spotify_integrations,
        handler: (_args: any, userId: string) => this.spotifyToolService.listSpotifyIntegrations(userId),
      },
      {
        schema: spotifyToolSchemas.get_user_playlists,
        handler: (args: { accountId?: string }, userId: string) => this.spotifyToolService.getUserPlaylists(userId, args.accountId),
      },
      {
        schema: spotifyToolSchemas.create_playlist,
        handler: (args: { name: string; description?: string; public?: boolean; accountId?: string }, userId: string) =>
          this.spotifyToolService.createPlaylist(userId, args.name, args.description, args.public, args.accountId),
      },
      {
        schema: spotifyToolSchemas.get_playlist_items,
        handler: (args: { playlistId: string; accountId?: string }, userId: string, _conversationId?: string, context?: ToolExecutionContext) =>
          this.spotifyToolService.getPlaylistItems(userId, args.playlistId, args.accountId, context?.abortSignal),
      },
      {
        schema: spotifyToolSchemas.get_playback_state,
        handler: (_args: any, userId: string) => this.spotifyToolService.getPlaybackState(userId),
      },
      {
        schema: spotifyToolSchemas.get_available_devices,
        handler: (_args: any, userId: string) => this.spotifyToolService.getAvailableDevices(userId),
      },
      {
        schema: spotifyToolSchemas.transfer_playback,
        handler: (args: any, userId: string) => this.spotifyToolService.transferPlayback(userId, args.deviceId, args.play),
      },
      {
        schema: spotifyToolSchemas.get_currently_playing_track,
        handler: (_args: any, userId: string) => this.spotifyToolService.getCurrentlyPlayingTrack(userId),
      },
      {
        schema: spotifyToolSchemas.start_playback,
        handler: (args: any, userId: string) => this.spotifyToolService.startPlayback(userId, args.deviceId, args.uris, args.contextUri),
      },
      {
        schema: spotifyToolSchemas.pause_playback,
        handler: (args: any, userId: string) => this.spotifyToolService.pausePlayback(userId, args.deviceId),
      },
      {
        schema: spotifyToolSchemas.skip_to_next,
        handler: (args: any, userId: string) => this.spotifyToolService.skipToNext(userId, args.deviceId),
      },
      {
        schema: spotifyToolSchemas.skip_to_previous,
        handler: (args: any, userId: string) => this.spotifyToolService.skipToPrevious(userId, args.deviceId),
      },
      {
        schema: spotifyToolSchemas.set_playback_volume,
        handler: (args: any, userId: string) => this.spotifyToolService.setPlaybackVolume(userId, args.volumePercent, args.deviceId),
      },
      {
        schema: spotifyToolSchemas.search_tracks,
        handler: (args: { query: string; limit?: number; accountId?: string }, userId: string) =>
          this.spotifyToolService.searchTracks(userId, args.query, args.limit, args.accountId),
      },
      {
        schema: spotifyToolSchemas.play_track_by_uri,
        handler: (args: any, userId: string) => this.spotifyToolService.startPlayback(userId, args.deviceId, [args.uri]),
      },
      {
        schema: spotifyToolSchemas.add_track_to_playlist,
        handler: (args: { playlistId: string; trackUris: string[]; position?: number; accountId?: string }, userId: string) =>
          this.spotifyToolService.addTrackToPlaylist(userId, args.playlistId, args.trackUris, args.position, args.accountId),
      },
    ];
  }
}
