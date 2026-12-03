import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const twitterToolSchemas = defineFunctionToolSchemas({
  generate_x_authorization_url: {
    "name": "generate_x_authorization_url",
    "description": "Generate an authorization URL for the user to authorize the application to access their X (Twitter) account",
    "parameters": {}
  },
  remove_x_integration: {
    "name": "remove_x_integration",
    "description": "Remove the X (Twitter) integration for the user. Optionally specify an account username to remove a specific integration. The user must be asked for confirmation before this action is performed.",
    "parameters": {
      "type": "object",
      "properties": {
        "accountUsername": {
          "type": "string",
          "description": "The Twitter account username to remove the integration for. If not provided, all Twitter integrations for the user will be removed."
        }
      },
      "required": [],
    }
  },
  list_x_integrations: {
    "name": "list_x_integrations",
    "description": "List all X (Twitter) integrations connected to the user's account",
    "parameters": {}
  },
  get_user_information: {
    "name": "get_user_information",
    "description": "Get information about a Twitter user by their username",
    "parameters": {
      "type": "object",
      "properties": {
        "username": {
          "type": "string",
          "description": "The Twitter username of the user (without the @ symbol)"
        }
      },
      "required": ["username"],
    }
  },
  get_user_posts: {
    "name": "get_user_posts",
    "description": "Get recent posts from a Twitter user by their account handle",
    "parameters": {
      "type": "object",
      "properties": {
        "accountHandle": {
          "type": "string",
          "description": "The Twitter account handle of the user (without the @ symbol)"
        }
      },
      "required": ["accountHandle"],
    }
  },
  get_user_bookmarks: {
    "name": "get_user_bookmarks",
    "description": "Get bookmarked posts from the user's primary linked X (Twitter) account",
    "parameters": {}
  },
});
