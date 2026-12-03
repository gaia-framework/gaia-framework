import { inject, injectable } from "inversify";
import { WebSocketAdapter } from "./adapters/WebSocketAdapter.js";
import { WebSocketController } from "./controllers/WebSocketController.js";
import { RootTypes } from "../di/types.js";

/**
 * Represents a WebSocket server that sets up the adapter and controller for handling WebSocket connections.
 */
@injectable()
export class WebSocketServer {
  /**
   * Creates a new instance of the WebSocketServer class.
   * @param adapter The WebSocket adapter to use for handling WebSocket connections.
   * @param controller The WebSocket controller to use for handling WebSocket connections.
   */
  constructor(
    @inject(RootTypes.WebSocketAdapter) private readonly adapter: WebSocketAdapter,
    @inject(RootTypes.WebSocketController) private readonly controller: WebSocketController,
  ) {}

  /**
   * Sets up the WebSocket server by configuring the adapter and controller.
   */
  public setup() {
    this.controller.setAdapter(this.adapter);
    this.adapter.setup();
  }

  /**
   * Closes the WebSocket server by disconnecting the adapter.
   *
   * This method ensures that the WebSocket server is properly shut down
   * and all active connections are terminated.
   */
  public async close(): Promise<void> {
    await this.adapter.disconnect();
  }
}
