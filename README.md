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

## Alerts

A project's settings page can hold up to 10 webhooks. Each is called when an issue is new, or when a resolved issue returns. The address of a Slack or Discord webhook works as it is.

Other receivers get a JSON body with `reason`, `project`, `issue` and `url`, and these headers:

| Header | Content |
| --- | --- |
| `X-DevPulse-Signature` | `sha256=` and the HMAC-SHA256, in hex, of the timestamp header, a dot and the raw body. The key is the webhook's signing secret |
| `X-DevPulse-Timestamp` | When the request was signed, in seconds since 1970 |
| `X-DevPulse-Delivery` | Id of the alert. A receiver can get the same alert twice, with the same id |

A failed alert is tried 6 times over about two and a half hours. Alerts of one webhook are sent at least 2 seconds apart. When a receiver answers 429, the webhook waits as long as `Retry-After` says, and this does not count as a failed attempt. Two optional settings are described in `backend/.env.example`: `DASHBOARD_URL` adds links to alerts, and `ALERTS_ALLOW_PRIVATE_ADDRESSES` decides whether alerts may call addresses inside your own network.

## Source maps

A release's source maps can be uploaded with a command of the SDK, and stack traces then show the original files, lines and functions. See the [SDK documentation](packages/sdk/README.md#source-maps).

## Limits

Each account can have 20 projects, and send 200 MB of event data in 24 hours. Events above that are refused with status 429 until the 24 hours are over. The optional settings `INGEST_DAILY_MB` and `ALLOW_REGISTRATION` in `backend/.env.example` change the amount and close the server for new accounts.

## Tests

The tests need the services running. They use their own databases.

```sh
npm run lint
npm run typecheck
npm test
npx playwright install chromium            # once, for the browser test
npm run test:e2e
```
