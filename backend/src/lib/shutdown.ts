import { logger } from "./logger.js";

/** Longer than sending an alert takes, and shorter than the 10 seconds that Docker gives a container by default. */
const TIME_LIMIT_MS = 7_000;

/**
 * Runs `finishWork` at the first SIGTERM or SIGINT and then ends the process.
 *
 * A database or Redis that does not answer could hold up the work forever, so the process ends after the time limit
 * in any case. No accepted event is lost then: its job is still in Redis and another worker takes it over.
 */
export function onShutdown(finishWork: () => Promise<unknown>): void {
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Shutting down");
    setTimeout(() => {
      logger.warn("Could not finish all work in time");
      process.exit(0);
    }, TIME_LIMIT_MS);
    try {
      await finishWork();
    } catch (err) {
      logger.error({ err }, "Could not finish all work");
    }
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
