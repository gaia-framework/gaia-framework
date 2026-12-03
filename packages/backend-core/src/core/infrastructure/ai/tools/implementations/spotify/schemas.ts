import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const spotifyToolSchemas = defineFunctionToolSchemas({
  generate_spotify_authorization_url: {
    name: "generate_spotify_authorization_url",
    description: "Generate an authorization URL for the user to authorize the application to access their Spotify account.",
    parameters: {}
  },
  remove_spotify_integration: {
    name: "remove_spotify_integration",
    description: "Remove the Spotify integration for the user. Optionally specify an account username to remove a specific integration. The user will be asked for confirmation before this action is performed.",
    parameters: {
      type: "object",
      properties: {
        accountUsername: {
          type: "string",
          description: "The Spotify account username to remove the integration for. If not provided, all Spotify integrations for the user will be removed."
        }
      },
      required: [],
    }
  },
  list_spotify_integrations: {
    name: "list_spotify_integrations",
    description: "List all Spotify integrations connected to the user's account.",
    parameters: {}
  },
  get_user_playlists: {
    name: "get_user_playlists",
    description: "Get the playlists of the logged-in Spotify user.",
    parameters: {}
  },
  create_playlist: {
    name: "create_playlist",
    description: "Create a new playlist for the logged-in Spotify user.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "The name of the playlist." },
        description: { type: "string", description: "The playlist description." },
        public: { type: "boolean", description: "Whether the playlist is public." }
      },
      required: ["name"]
    }
  },
  get_playlist_items: {
    name: "get_playlist_items",
    description: "Get the tracks in a Spotify playlist, including song name and artist(s).",
    parameters: {
      type: "object",
      properties: {
        playlistId: { type: "string", description: "The Spotify playlist ID." }
      },
      required: ["playlistId"]
    }
  },
  get_playback_state: {
    name: "get_playback_state",
    description: "Get the current playback state for the logged-in Spotify user.",
    parameters: {}
  },
  get_available_devices: {
    name: "get_available_devices",
    description: "Get the list of available Spotify playback devices for the user.",
    parameters: {}
  },
  transfer_playback: {
    name: "transfer_playback",
    description: "Transfer playback to a specific Spotify device.",
    parameters: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "The Spotify device ID to transfer playback to." },
        play: { type: "boolean", description: "Whether to start playback on the new device (default: false)." }
      },
      required: ["deviceId"]
    }
  },
  get_currently_playing_track: {
    name: "get_currently_playing_track",
    description: "Get the currently playing track for the logged-in Spotify user.",
    parameters: {}
  },
  start_playback: {
    name: "start_playback",
    description: "Start or resume playback on the user's Spotify account. Only one of 'uris' or 'contextUri' should be provided.",
    parameters: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "The Spotify device ID to play on." },
        uris: { type: "array", items: { type: "string" }, description: "An array of Spotify track URIs to play." },
        contextUri: { type: "string", description: "A Spotify context URI (album, playlist, etc.) to play." }
      },
      required: []
    }
  },
  pause_playback: {
    name: "pause_playback",
    description: "Pause playback on the user's Spotify account.",
    parameters: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "The Spotify device ID to pause playback on." }
      },
      required: []
    }
  },
  skip_to_next: {
    name: "skip_to_next",
    description: "Skip to the next track in the user's Spotify playback.",
    parameters: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "The Spotify device ID to skip on." }
      },
      required: []
    }
  },
  skip_to_previous: {
    name: "skip_to_previous",
    description: "Skip to the previous track in the user's Spotify playback.",
    parameters: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "The Spotify device ID to skip on." }
      },
      required: []
    }
  },
  set_playback_volume: {
    name: "set_playback_volume",
    description: "Set the playback volume for the user's Spotify account.",
    parameters: {
      type: "object",
      properties: {
        volumePercent: { type: "integer", description: "The volume percentage (0-100)." },
        deviceId: { type: "string", description: "The Spotify device ID to set volume on." }
      },
      required: ["volumePercent"]
    }
  },
  search_tracks: {
    name: "search_tracks",
    description: "Search for tracks on Spotify by query string.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "The search query (artist, song, etc.)." },
        limit: { type: "integer", description: "Maximum number of results to return." }
      },
      required: ["query"]
    }
  },
  play_track_by_uri: {
    name: "play_track_by_uri",
    description: "Play a specific track on Spotify by its URI.",
    parameters: {
      type: "object",
      properties: {
        uri: { type: "string", description: "The Spotify track URI to play." },
        deviceId: { type: "string", description: "The Spotify device ID to play on." }
      },
      required: ["uri"]
    }
  },
  add_track_to_playlist: {
    name: "add_track_to_playlist",
    description: "Add one or more tracks to a Spotify playlist by playlist ID and track URIs.",
    parameters: {
      type: "object",
      properties: {
        playlistId: { type: "string", description: "The Spotify playlist ID." },
        trackUris: { type: "array", items: { type: "string" }, description: "An array of Spotify track URIs to add (max 100)." },
        position: { type: "integer", description: "The position to insert the tracks (0-based). If omitted, tracks are appended." }
      },
      required: ["playlistId", "trackUris"]
    }
  },
});
