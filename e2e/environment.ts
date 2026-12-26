/** Separate ports, database and Redis database, so the tests never touch development data. */
export const API_URL = "http://127.0.0.1:3105";
export const DASHBOARD_URL = "http://localhost:5183";
export const DEMO_PORT = 5184;
export const BUILT_DEMO_PORT = 5185;

export const backendEnv = {
  NODE_ENV: "development",
  PORT: "3105",
  DATABASE_URL: "postgresql://devpulse:devpulse@127.0.0.1:5432/devpulse_e2e",
  REDIS_URL: "redis://127.0.0.1:6379/9",
};
