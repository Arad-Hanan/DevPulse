import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { redis } from "./lib/redis.js";
import { onShutdown } from "./lib/shutdown.js";
import { closeLiveStreams } from "./realtime/live-streams.js";

const app = createApp({
  healthChecks: {
    postgres: () => prisma.$queryRaw`SELECT 1`,
    redis: () => redis.ping(),
  },
});

const server = app.listen(env.PORT, (error) => {
  if (error) {
    logger.fatal({ err: error }, "Server failed to start");
    process.exit(1);
  }
  logger.info(`Server listening on port ${env.PORT}`);
});

onShutdown(async () => {
  const closed = new Promise((resolve) => server.close(resolve));
  const closeConnections = () => {
    void closeLiveStreams();
    server.closeIdleConnections();
  };
  closeConnections();
  // Again and again, for connections that finish a request, or open a live stream, only after this moment.
  setInterval(closeConnections, 100);
  await closed;
});
