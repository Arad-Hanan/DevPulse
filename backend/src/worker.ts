import { logger } from "./lib/logger.js";
import { onShutdown } from "./lib/shutdown.js";
import { startWorkers } from "./workers/index.js";

const workers = startWorkers();
logger.info("Worker started");

onShutdown(() => workers.close());
