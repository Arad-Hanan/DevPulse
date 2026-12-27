# DevPulse

DevPulse collects the errors of your apps and shows them in a dashboard, like a small Sentry. An SDK reports errors from browser and Node.js apps. Identical errors are grouped into one issue, the dashboard updates live, and webhooks tell you about new issues. You run it on your own machine or server.

It is built with Node.js, TypeScript, PostgreSQL (Prisma), Redis and React.

**[Open the live demo](https://arad-hanan.github.io/DevPulse/)**. It is the real dashboard with made-up errors, and runs only in your browser.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png" />
  <img src="docs/images/dashboard-light.png" alt="The page of a project: a chart of the events of the last 24 hours, and the list of its unresolved issues" />
</picture>

## Highlights

- **Accepted events are not lost.** The API answers only after the event is on disk in a queue. In the [load tests](tests/load/README.md), 1.06 million accepted events were checked against the database, and none was missing.
- **Live dashboard.** With 300 open streams, a change reached all of them within 63 ms (p99).
- **Readable stack traces.** Uploaded source maps turn minified code back into the original files, lines and functions.
- **Alerts** by signed webhooks when an issue is new or returns, also to Slack and Discord.
- **Tested** with unit, integration and browser tests in CI, which also builds and starts the production containers.

How it works, and what can still go wrong, is in [Architecture](docs/architecture.md).

## Quick start

You need Node.js 24.16 or later and Docker. Clone this repository and run these commands in its root folder:

```sh
npm install
npm run services:up                        # PostgreSQL and Redis
cp backend/.env.example backend/.env
npm run db:generate -w backend
npm run db:deploy -w backend
npm run dev                                # API, worker and dashboard
```

Open http://localhost:5173, register and create a project. The ports 3000, 5173, 5432 and 6379 must be free.

To see errors arrive, use the demo app:

1. In the project, open "Connect an app" and copy the API key.
2. Copy `examples/demo-app/.env.example` to `examples/demo-app/.env` and paste the key.
3. Run `npm run demo` in a second terminal and open http://localhost:5174.
4. Click the buttons and watch the errors arrive in the dashboard.

To stop, press Ctrl+C and run `npm run services:down`. The data stays for the next time.

## Documentation

| Page | Content |
| --- | --- |
| [Getting started](docs/getting-started.md) | Connect your own browser app or Node.js service |
| [SDK](packages/sdk/README.md) | All options, what is sent and removed, source maps, delivery |
| [API](docs/api.md) | Report events without the SDK, read data with a script, [limits](docs/api.md#limits), [webhooks](docs/api.md#webhooks) |
| [Deployment](docs/deployment.md) | Run it on a server: HTTPS, upgrade, backup |
| [Architecture](docs/architecture.md) | How an event flows, how errors are grouped, what can be lost or arrive twice |

## Deployment

The files in `deploy/` run the whole system with Docker Compose. See [Deployment](docs/deployment.md), also for [HTTPS](docs/deployment.md#https) and the address of your own proxy.

## Development

| Folder | Purpose |
|---|---|
| `backend/` | API server and background worker. Its settings are described in `backend/.env.example` |
| `frontend/` | Dashboard. `frontend/demo/` holds the live demo: `npm run dev:demo -w frontend` |
| `packages/shared/` | Validation schemas and API types used by both sides |
| `packages/sdk/` | Client library that captures errors in monitored apps |
| `examples/demo-app/` | An app with buttons that cause errors |
| `e2e/` | Browser test of the whole system |
| `deploy/` | Production setup with Docker |

The frontend and backend never import from each other. They share code only through `packages/shared`.

### Tests

The tests need the services running. They use their own databases.

```sh
npm run lint
npm run typecheck
npm test
npx playwright install chromium            # once, for the browser test
npm run test:e2e
```
