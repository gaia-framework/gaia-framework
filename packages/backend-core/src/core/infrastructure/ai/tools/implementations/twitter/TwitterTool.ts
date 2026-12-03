import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { twitterToolSchemas } from "./schemas.js";
import { TwitterToolService } from "./TwitterToolService.js";

@injectable()
export class TwitterTool extends BaseTool {
  id: string = "x";
  description: string = "X (Twitter) tool";

  constructor(
    @inject(CoreTypes.TwitterToolService) private readonly twitterToolService: TwitterToolService
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: twitterToolSchemas.generate_x_authorization_url,
        handler: (_args: any, userId: string) => this.twitterToolService.generateAuthorizationUrl(userId),
      },
      {
        schema: twitterToolSchemas.remove_x_integration,
        handler: (args: any, userId: string) => this.twitterToolService.removeXIntegration(userId, args.accountUsername),
      },
      {
        schema: twitterToolSchemas.list_x_integrations,
        handler: (_args: any, userId: string) => this.twitterToolService.listXIntegrations(userId),
      },
      {
        schema: twitterToolSchemas.get_user_information,
        handler: (args: any, userId: string) => this.twitterToolService.getUserInformation(args.username, userId),
      },
      {
        schema: twitterToolSchemas.get_user_posts,
        handler: (args: any, userId: string) => this.twitterToolService.getUserPosts(args.accountHandle, userId),
      },
      {
        schema: twitterToolSchemas.get_user_bookmarks,
        handler: (_args: unknown, userId: string) => this.twitterToolService.getUserBookmarks(userId),
      },
    ];
  }
}
