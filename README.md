# DevPulse

A real-time error monitoring system (a mini Sentry), built with Node.js, TypeScript, PostgreSQL (Prisma) and Redis.

> Status: early development. The repository currently contains the folder structure only.

## Structure

| Folder | Purpose |
|---|---|
| `backend/` | API server and background worker |
| `frontend/` | Dashboard |
| `packages/shared/` | Validation schemas and API types used by both sides |
| `packages/sdk/` | Client library that captures errors in monitored apps |

The frontend and backend never import from each other. They share code only through `packages/shared`.

## How an error flows through the system

1. The SDK sends the error to the API with the project's API key.
2. The API validates it, adds it to a Redis queue and responds immediately.
3. The worker groups it into an issue by fingerprint and saves it to PostgreSQL.
4. The worker publishes the change through Redis Pub/Sub, and the API pushes it to open dashboards.
