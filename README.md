# DevPulse

A real-time error monitoring system (a mini Sentry), built with Node.js, TypeScript, PostgreSQL (Prisma) and Redis.

> Status: early development. The backend foundation is in place; error collection is not built yet.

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

## Local setup

Requires Node.js 24+ and Docker.

```sh
npm install
npm run services:up                        # PostgreSQL and Redis
cp backend/.env.example backend/.env
npm run db:generate -w backend
npm run db:deploy -w backend
npm run dev -w backend                     # http://localhost:3000/health
```

Run `npm run typecheck` and `npm test` to check the code. The tests need the services running.
