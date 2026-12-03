import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { spotifyToolSchemas } from "./schemas.js";
import { SpotifyToolService } from "./SpoitifyToolService.js";

@injectable()
export class SpotifyTool extends BaseTool {
  id: string = "spotify";
  description: string = "Spotify tool";

  constructor(
    @inject(CoreTypes.SpotifyToolService) private readonly spotifyToolService: SpotifyToolService
  ) {
    super();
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
        handler: (_args: any, userId: string) => this.spotifyToolService.getUserPlaylists(userId),
      },
      {
        schema: spotifyToolSchemas.create_playlist,
        handler: (args: any, userId: string) => this.spotifyToolService.createPlaylist(userId, args.name, args.description, args.public),
      },
      {
        schema: spotifyToolSchemas.get_playlist_items,
        handler: (args: any, userId: string) => this.spotifyToolService.getPlaylistItems(userId, args.playlistId),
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
        handler: (args: any, userId: string) => this.spotifyToolService.searchTracks(userId, args.query, args.limit),
      },
      {
        schema: spotifyToolSchemas.play_track_by_uri,
        handler: (args: any, userId: string) => this.spotifyToolService.startPlayback(userId, args.deviceId, [args.uri]),
      },
      {
        schema: spotifyToolSchemas.add_track_to_playlist,
        handler: (args: any, userId: string) => this.spotifyToolService.addTrackToPlaylist(userId, args.playlistId, args.trackUris, args.position),
      },
    ];
  }
}
