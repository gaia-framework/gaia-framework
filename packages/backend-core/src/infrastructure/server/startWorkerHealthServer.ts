import { createServer } from "node:http";
import { LoggerService } from "../../core/domain/ports/services/LoggerService.js";
import { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import { gaiaProcessHealth } from "../runtime/GaiaProcessHealth.js";

export async function startWorkerHealthServer(
  port: number,
  loggerService: LoggerService,
  workerRoles?: Readonly<Record<string, "started" | "disabled">>,
): Promise<WorkerHostHandle> {
  const hasActiveRole = workerRoles === undefined || Object.values(workerRoles).includes("started");
  const server = createServer((request, response) => {
    if (request.url === "/health/live") {
      response.writeHead(gaiaProcessHealth.isLive() ? 200 : 500, {
        "Content-Type": "application/json",
      });
      response.end(JSON.stringify({ status: "live" }));
      return;
    }

    if (request.url === "/health/ready") {
      void gaiaProcessHealth.getReadiness().then(snapshot => {
        const ready = snapshot.ready && hasActiveRole;
        response.writeHead(ready ? 200 : 503, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify({ ...snapshot, ready, workerRoles }));
      });
      return;
    }

    if (request.url === "/health") {
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.end("OK");
      return;
    }

    response.writeHead(404);
    response.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => {
      server.off("error", reject);
      resolve();
    });
  });

  loggerService.info("[WorkerHealth] Health server is listening", { port });

  return {
    async stop() {
      gaiaProcessHealth.beginDrain();
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    },
  };
}
