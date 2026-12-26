# DevPulse

A real-time error monitoring system (a mini Sentry), built with Node.js, TypeScript, PostgreSQL (Prisma) and Redis.

> Status: the MVP works locally. It is not ready for production yet.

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

Requires Node.js 24.16 or later and Docker.

```sh
npm install
npm run services:up                        # PostgreSQL and Redis
cp backend/.env.example backend/.env
npm run db:generate -w backend
npm run db:deploy -w backend
npm run dev                                # API, worker and dashboard
```

Open the dashboard at http://localhost:5173, register and create a project.

### Try it with the demo app

1. In the project, open "Connect an app" and copy the API key.
2. Copy `examples/demo-app/.env.example` to `examples/demo-app/.env` and paste the key.
3. Run `npm run demo` in a second terminal and open http://localhost:5174.
4. Click the buttons and watch the errors arrive in the dashboard.

To monitor another app, see the [SDK documentation](packages/sdk/README.md).

## Tests

The tests need the services running. They use their own databases.

```sh
npm run lint
npm run typecheck
npm test
npx playwright install chromium            # once, for the browser test
npm run test:e2e
```
