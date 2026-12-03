import { Container } from "inversify";
import { ExecutionRunTypes } from "./types.js";
import { ExecutionRunDao } from "../persistence/dao/ExecutionRunDao.js";
import { KnexExecutionRunDao } from "../persistence/dao/knex/KnexExecutionRunDao.js";
import { ExecutionRunRepository } from "../../domain/ports/repositories/ExecutionRunRepository.js";
import { ExecutionRunRepositoryImpl } from "../persistence/repositories/ExecutionRunRepositoryImpl.js";
import { ExecutionRunAppService } from "../../application/services/ExecutionRunAppService.js";
import { ExecutionRunAppServiceImpl } from "../../application/services/ExecutionRunAppServiceImpl.js";
import { ExecutionRunRouter } from "../api/ExecutionRunRouter.js";
import { ExecutionRunController } from "../api/ExecutionRunController.js";

export function registerExecutionsModule(container: Container) {
  container.bind<ExecutionRunDao>(ExecutionRunTypes.ExecutionRunDao).to(KnexExecutionRunDao).inSingletonScope();

  container.bind<ExecutionRunRepository>(ExecutionRunTypes.ExecutionRunRepository).to(ExecutionRunRepositoryImpl).inSingletonScope();

  container.bind<ExecutionRunAppService>(ExecutionRunTypes.ExecutionRunAppService)
    .to(ExecutionRunAppServiceImpl)
    .inSingletonScope();

  container.bind<ExecutionRunController>(ExecutionRunTypes.ExecutionRunController)
    .to(ExecutionRunController)
    .inTransientScope();

  container.bind<ExecutionRunRouter>(ExecutionRunTypes.ExecutionRunRouter)
    .to(ExecutionRunRouter)
    .inSingletonScope();
}