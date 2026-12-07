import { AppError } from "../../../shared/types/errorTypes.js";

/** The definition was rejected before its watcher or native rule could be saved. */
export class WatcherDefinitionError extends AppError {}
