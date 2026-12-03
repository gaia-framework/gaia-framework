import { AllowedUserAppService } from "../services/access-control/AllowedUserAppService.js";
import { ConfigService } from "@gaia-framework/config";
import { getActiveConfigService } from "../../../../infrastructure/runtime/runtimeContext.js";

export async function isAllowedUser(
  allowedUserAppService: AllowedUserAppService,
  email: string,
  configService: ConfigService = getActiveConfigService(),
): Promise<boolean> {
  if (configService.getString('gaiaAccessMode') === "restricted") {
    return await allowedUserAppService.isAllowed(email);
  }
  return true;
}