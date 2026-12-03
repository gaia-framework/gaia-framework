import { Container } from "inversify";
import { AdminAppService } from "../../application/services/AdminAppService.js";
import AdminTypes from "./types.js";
import { AdminRouter } from "../api/v1/AdminRouter.js";
import { AdminController } from "../api/v1/AdminController.js";
import { MetricsMiddleware } from "../api/v1/middleware/metricsMiddleware.js";
import { AdminAppServiceImpl } from "../../application/services/AdminAppServiceImpl.js";
import type { BotServiceCredentialStore } from '../../application/ports/BotServiceCredentialStore.js';
import { BotServiceCredentialUnitOfWork } from '../../application/services/BotServiceCredentialUnitOfWork.js';

export function registerAdminModule(container: Container) {
  container.bind<BotServiceCredentialStore>(AdminTypes.BotServiceCredentialStore).to(BotServiceCredentialUnitOfWork).inSingletonScope();
  container.bind<AdminAppService>(AdminTypes.AdminAppService).to(AdminAppServiceImpl).inSingletonScope();

  container.bind<MetricsMiddleware>(AdminTypes.MetricsMiddleware).to(MetricsMiddleware).inSingletonScope();
  container.bind<AdminRouter>(AdminTypes.AdminRouter).to(AdminRouter).inSingletonScope();
  container.bind<AdminController>(AdminTypes.AdminController).to(AdminController).inTransientScope();
}
