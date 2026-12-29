import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { SharedTypes } from "../../../../../shared/di/types.js";
import type {
  GitHubAppProfile,
  GitHubAppProfileResolver,
} from "../../../../../shared/integrations/github/GitHubAppProfile.js";

@injectable()
export class GitHubAppProfileResolverImpl implements GitHubAppProfileResolver {
  constructor(@inject(SharedTypes.ConfigService) private readonly config: ConfigService) {}

  async resolve(profileName: string): Promise<GitHubAppProfile> {
    const prefix = profileName === "interactive"
      ? "integrations.github.app"
      : `integrations.github.appProfiles.${profileName}`;
    const appId = this.config.getOptionalString(`${prefix}.appId`)?.trim();
    if (!appId) throw new Error(`GitHub App profile ${profileName} is missing appId`);

    const inlineKey = this.config.getOptionalString(`${prefix}.privateKey`)?.trim();
    const keyPath = this.config.getOptionalString(`${prefix}.privateKeyPath`)?.trim();
    if (Boolean(inlineKey) === Boolean(keyPath)) {
      throw new Error(`GitHub App profile ${profileName} requires exactly one private-key source`);
    }
    const privateKey = inlineKey
      ? inlineKey.replaceAll(String.raw`\n`, "\n")
      : await readPrivateKey(keyPath!);
    if (!privateKey.includes("PRIVATE KEY")) {
      throw new Error(`GitHub App profile ${profileName} private key is invalid`);
    }
    const webhookSecret = this.config.getOptionalString(`${prefix}.webhookSecret`);
    return Object.freeze({
      name: profileName,
      appId,
      appSlug: this.config.getOptionalString(`${prefix}.appSlug`)?.trim() || undefined,
      webhookSecret: webhookSecret?.trim() ? webhookSecret : undefined,
      privateKey,
    });
  }
}

async function readPrivateKey(configuredPath: string): Promise<string> {
  const path = isAbsolute(configuredPath) ? configuredPath : resolve(configuredPath);
  const value = await readFile(path, "utf8");
  return value.trim();
}
