# Architecture

## The way of an event

```text
app with SDK ──> API ──> Redis queue ──> worker ──> PostgreSQL
                  ▲                        │  │
                  │                        │  └──> webhooks
                  │                        ▼
dashboard <───────┴────────────────── Redis Pub/Sub
```

1. The SDK sends the error to the API, with the API key of the project.
2. The API checks the key, the limits and the fields. It adds the event to a queue in Redis and answers with status 202, without waiting until the event is saved.
3. The worker takes the event from the queue and finds its issue by a [fingerprint](#how-events-become-issues). One transaction in PostgreSQL saves the event, the new count of the issue, and the alerts that this causes.
4. The worker says through Redis Pub/Sub that the issue changed. The API passes this on to open dashboards, which then load the new data from the API.
5. The worker sends the waiting alerts to their webhooks.

## What each part owns

| Part | Code | Responsibility |
| --- | --- | --- |
| SDK | `packages/sdk/` | Catches errors, removes known secrets, retries. Also has the upload command for source maps |
| API | `backend/src/server.ts` | Accepts events, serves the data of the dashboard, passes on live updates |
| Worker | `backend/src/worker.ts` | Saves events, sends alerts, deletes old data |
| Dashboard | `frontend/` | Shows the data. Uses only the [API](api.md#dashboard-api) |
| Shared schemas | `packages/shared/` | Validation and types of the API. The frontend and the backend share code only here |
| PostgreSQL | `backend/prisma/schema.prisma` | Accounts, projects, issues, events, alerts and source maps |
| Redis | | The queue, logins, rate limits and live updates |

## How events become issues

Events of one project belong to the same issue if these are equal:

- The type of the error.
- The message. Numbers, UUIDs and long hexadecimal values do not matter: "Order 17 failed" and "Order 18 failed" are one issue.
- The function and file names in the first 5 lines of the stack trace that name a file. Line numbers, the server name and hashes in file names do not matter. Files of Node.js itself are skipped.

Stack traces are read in the formats of Chrome, Node.js, Firefox and Safari. If no line is recognised, the type and the message decide.

The status of the issue decides what a further event does:

| Status | Further event |
| --- | --- |
| `UNRESOLVED` | Is counted |
| `RESOLVED` | Is counted. The issue becomes `UNRESOLVED`, and an alert is created |
| `IGNORED` | Is counted. The issue stays ignored, without an alert |

## Guarantees

### Events

- **Before status 202, an event can be lost.** The SDK keeps waiting events only in memory and gives up at some point. See [Delivery](../packages/sdk/README.md#delivery).
- **After status 202, an event survives a restart or crash of the API, the worker or Redis.** For this, Redis must keep its data. In the [production setup](deployment.md), each event is on disk before the API answers. In the development setup, Redis writes to disk once a second, so a crash can lose the last second.
- If PostgreSQL is not available, events wait in the queue. The worker tries to save each one for about two days. Then it puts the event aside, and nothing tries it again.
- An accepted event is dropped if its project is deleted before the event is saved.
- **An event that is sent twice with the same id is counted once.** The SDK gives every event an id. Without an id, each request is a new event. See [Repeated ids](api.md#repeated-ids).
- Events can be saved in a different order than they were sent. `firstSeen` and `lastSeen` use the time of the error, so this does not change them.

### Alerts

- An alert is created in the same transaction as the event, so a crash neither loses it nor creates it twice.
- **It can arrive twice**, for example if the worker crashes before it notes the answer of the receiver. Both have the same id.
- **It can be lost** if the receiver fails at every [attempt](api.md#delivery-of-alerts), or if the webhook is turned off or deleted meanwhile.

### Live updates

They only say that something changed, and they can be lost. The dashboard loads its data again after an interrupted connection.

### Deleted data

- Events are deleted after 30 days, or after `EVENT_RETENTION_DAYS`. Issues and their counts stay, so an old issue can have a count but no events.
- Source maps are deleted 90 days after their last upload.
- Finished alerts are deleted after 30 days. The webhooks stay.
