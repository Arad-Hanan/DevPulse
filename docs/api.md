# API

- [Report an event](#report-an-event) without the SDK
- [Dashboard API](#dashboard-api), for reading and changing what the dashboard shows
- [Errors](#errors)
- [Webhooks](#webhooks), and how to check their signature

All paths start with the address of your DevPulse. The examples use a server on your own machine. Set the address once, in a POSIX shell such as Git Bash on Windows:

```sh
DEVPULSE=http://localhost:3000
```

Requests and answers are JSON in UTF-8. Every request with a body needs the header `content-type: application/json`. Without it the body is ignored, and the answer is 400 with "expected object, received undefined". Times are in ISO 8601, and those in answers are in UTC.

## Report an event

`POST /api/ingest/events` takes one event. The project's API key goes into the header `x-api-key`. You find it on the project page under "Connect an app".

```sh
API_KEY=your-project-api-key

curl -i "$DEVPULSE/api/ingest/events" \
  -H "x-api-key: $API_KEY" \
  -H "content-type: application/json" \
  -d '{
    "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
    "type": "TypeError",
    "message": "Cannot read properties of undefined (reading '\''price'\'')",
    "stackTrace": "TypeError: Cannot read properties of undefined\n    at total (https://shop.example.com/assets/cart.js:12:7)",
    "browser": "Mozilla/5.0 (X11; Linux x86_64) Firefox/150.0",
    "url": "https://shop.example.com/cart",
    "environment": "production",
    "release": "1.4.2",
    "timestamp": "2026-12-26T10:30:00Z",
    "payload": { "cartItems": 3 }
  }'
```

The answer is status 202 with the id under which DevPulse saves the event:

```json
{ "id": "8ed3f9a1-52cf-8f6c-8b07-5c0b7a9e2d41" }
```

This id is never the one that you sent. It is the `id` of the event in the [dashboard API](#dashboard-api). Status 202 means that the event is accepted. The issue appears in the dashboard as soon as the worker has saved it.

### Fields

Only `message` is required. Leave out a field that you do not know: `null` is refused.

| Field | Limit | Meaning |
| --- | --- | --- |
| `message` | 2,000 characters | The error message |
| `type` | 200 characters | The class of the error. `Error` if missing. It becomes the start of the issue's title and is not saved with the event |
| `stackTrace` | 50,000 characters | Also used for [grouping](architecture.md#how-events-become-issues) |
| `browser` | 500 characters | The user agent. The server does not read it from the request |
| `url` | 2,000 characters | The page or address where the error happened |
| `environment` | 100 characters | Where the app runs, such as `production` |
| `release` | 200 characters | The version of the app. It connects the event with uploaded [source maps](../packages/sdk/README.md#source-maps) |
| `timestamp` | ISO 8601 with seconds and `Z` or an offset such as `+02:00` | When the error happened |
| `payload` | An object, 20 levels deep | Your own data, such as an order number |
| `id` | A UUID | Your own id of the event. See [Repeated ids](#repeated-ids) |

- **Longer texts are cut**, not refused. So keep what matters at the start.
- **The whole body can have 256 KB** (262,144 bytes). A larger one is refused with 413.
- `payload` can hold any JSON values. Anything below the 20th level becomes `[Truncated]`.
- The server uses the time of arrival if `timestamp` is missing, in the future, or older than events are kept (30 days by default).
- `environment` and `release` lose spaces at the start and end. An empty one counts as missing.
- Unknown fields are ignored.
- **The server does not remove secrets.** Only the SDK does that.

### Answers

| Status | Code | Meaning | Send again? |
| --- | --- | --- | --- |
| 202 | | Accepted | No |
| 400 | `invalid_json`, `invalid_request` | The body is not JSON, or a field is wrong. The message names the field | No |
| 401 | `invalid_api_key` | The key is missing or unknown, or was replaced | No |
| 403 | `origin_not_allowed` | The request came from a website that is not in the project's list of allowed websites | No |
| 413 | `too_large` | The body is larger than 256 KB | No |
| 429 | `rate_limited` | A [limit](#limits) is reached | After the time in `Retry-After` |
| 500 or higher | such as `unavailable` | DevPulse cannot accept events right now | Yes |

Errors have the [usual format](#errors), but a proxy in front of DevPulse can answer with something else. So decide by the status.

Browsers may send events from any website, as long as the project has no list of allowed websites. Clients that send no `Origin` header, such as curl or a server, are not checked against the list.

### Limits

| Limit | Counted for | If it is reached |
| --- | --- | --- |
| 1,000 requests a minute | Each IP address | Refused until the minute is over |
| 1,000 requests a minute | Each project | Refused until the minute is over |
| 200 MB of event data in 24 hours | All projects of an account together | Refused until the 24 hours are over |

- Refused requests count too.
- An event counts with its size plus 1 KB. With events of 4 KB, 200 MB are 40,000 events a day.
- The 24 hours start with the first event and do not slide. If the amount is used up after 2 hours, **all projects of the account record nothing for the other 22 hours**.
- Meanwhile the dashboard shows "New errors are not being recorded" on the list of projects and on each project's page, with the time when recording continues. [`GET /api/usage`](#account) gives the same information.
- The server setting `INGEST_DAILY_MB` changes the amount.

Status 429 comes with the header `Retry-After` in seconds. It is never more than an hour, so with the daily limit it can be reached again after the wait.

### Retry

- Wait at least as long as `Retry-After` says. Without it, wait a few seconds, and longer after each failure.
- Stop after some attempts, and limit how many events wait.
- **Give each event an `id` and repeat it.** An event can be accepted although the answer was lost or was a 503.
- Send the original `timestamp`. Otherwise the event gets the time of the last attempt.

The SDK does all of this. Its [Delivery](../packages/sdk/README.md#delivery) section has numbers that you can start with.

### Repeated ids

If a project gets an `id` again, the answer is 202 with the same id as before, and the event is not counted again. The content of the repeated event is ignored, even if it is different. This works as long as the first event is stored, which is 30 days by default.

Create a random UUID for each error. The same `id` in another project is another event.

## Dashboard API

Everything that the dashboard shows is available here. There are no access tokens. You log in with an account and send its session cookie. The API sends no CORS headers for these paths, so the pages of other websites cannot use them.

### Log in

```sh
curl "$DEVPULSE/api/auth/login" -c cookies.txt \
  -H "content-type: application/json" \
  -d '{ "email": "you@example.com", "password": "your-password" }'
```

`-c` saves the cookie `devpulse_session` in a file, and `-b` sends it. **The file gives access to your account**, so [log out](#log-out) at the end. A login ends after 7 days in any case. In production the cookie needs [HTTPS](deployment.md#https).

List your projects and use the `id` of one:

```sh
curl -b cookies.txt "$DEVPULSE/api/projects"

PROJECT_ID=your-project-id
curl -b cookies.txt "$DEVPULSE/api/projects/$PROJECT_ID/issues?status=UNRESOLVED&limit=10"
```

Change something with a JSON body:

```sh
ISSUE_ID=your-issue-id
curl -b cookies.txt -X PATCH "$DEVPULSE/api/issues/$ISSUE_ID" \
  -H "content-type: application/json" \
  -d '{ "status": "RESOLVED" }'
```

### Paging

Issues and events come in pages:

```json
{ "items": [], "nextCursor": null }
```

| Parameter | Meaning |
| --- | --- |
| `limit` | Items on a page, from 1 to 100. The default is 50 |
| `cursor` | The `nextCursor` of the page before. Leave it out for the first page |

`nextCursor` is `null` on the last page. Keep the other parameters the same on all pages:

```sh
curl -b cookies.txt "$DEVPULSE/api/projects/$PROJECT_ID/issues?limit=1"

CURSOR=the-next-cursor
curl -b cookies.txt "$DEVPULSE/api/projects/$PROJECT_ID/issues?limit=1&cursor=$CURSOR"
```

The newest come first. An issue that gets a new event while you read moves to the start, so you do not see it on a later page.

### Log out

```sh
curl -b cookies.txt -X POST "$DEVPULSE/api/auth/logout"
rm cookies.txt
```

### Account

| Request | Body | Answer |
| --- | --- | --- |
| `POST /api/auth/register` | `email`, `password` with 8 to 200 characters, optional `name` | 201 and the user. Also logs in |
| `POST /api/auth/login` | `email`, `password` | The user |
| `POST /api/auth/logout` | | 204 |
| `GET /api/auth/me` | | The user: `id`, `email`, `name` |
| `GET /api/usage` | | `maxBytes`, the amount of event data that the account may send in 24 hours, and `refusedUntil` |

`refusedUntil` is `null` as long as events are accepted. After an event was refused because of the daily [limit](#limits), it is the time when new events are accepted again.

An IP address can register or log in 50 times in 15 minutes, and try 10 logins for the same email address. Successful ones count too, so a script should keep its cookie.

### Projects

| Request | Body | Answer |
| --- | --- | --- |
| `GET /api/projects` | | An array of all projects, newest first |
| `POST /api/projects` | `name` | 201 and the project |
| `GET /api/projects/:projectId` | | The project |
| `PATCH /api/projects/:projectId` | `name`, `allowedOrigins` | The project |
| `POST /api/projects/:projectId/rotate-key` | | The project with a new API key. The old key stops working immediately |
| `DELETE /api/projects/:projectId` | | 204. Deletes all its data too |

- A project has `id`, `name`, `apiKey`, `allowedOrigins` and `createdAt`.
- `name` has up to 100 characters.
- `allowedOrigins` is the list of websites that may send events from a browser, up to 50, such as `["https://shop.example.com"]`. The new list replaces the old one. An empty list allows all.
- An account can have 20 projects.
- Replacing keys and deleting projects are limited to 20 requests a minute together.

### Issues and events

| Request | Parameters or body | Answer |
| --- | --- | --- |
| `GET /api/projects/:projectId/issues` | `status`, `search`, `environment`, [paging](#paging) | A page of issues, sorted by `lastSeen` |
| `GET /api/projects/:projectId/environments` | | An array of the names seen in the project, at most 100 |
| `GET /api/issues/:issueId` | | The issue |
| `PATCH /api/issues/:issueId` | Body: `status` | The issue |
| `GET /api/issues/:issueId/events` | [Paging](#paging) | A page of events, sorted by `timestamp` |
| `GET /api/issues/:issueId/events/:eventId/stack` | | The stack trace with original files and lines |
| `GET /api/projects/:projectId/stats` | `period`, `timeZone` | Events per hour or day |
| `GET /api/issues/:issueId/stats` | `period`, `timeZone` | The same for one issue |

- An issue has `id`, `projectId`, `title`, `status`, `count`, `environments`, `firstSeen` and `lastSeen`. It remembers up to 20 environments.
- `status` is `UNRESOLVED`, `RESOLVED` or `IGNORED`. [Architecture](architecture.md#how-events-become-issues) says what each one does.
- `search` finds a text of up to 200 characters anywhere in the title. Upper and lower case are the same.
- An event has `id`, `issueId`, `message`, `stackTrace`, `browser`, `url`, `payload`, `environment`, `release` and `timestamp`. Missing values are `null`.
- `stack` answers with `stackTrace`, or with `null` and a `reason`: `no_frames`, `no_release`, `no_maps`, `no_match` (no source map for these files) or `no_position` (the source maps are from another build). It also has `minified`, and `file` with a file that has no source map. It is limited to 60 requests a minute.
- `period` is `24h` (the default, by hour), `7d` or `30d` (both by day). The last hour or day is not over yet.
- `timeZone` decides when a day starts, such as `Asia/Jerusalem`. The default is `UTC`.
- Statistics have `buckets`, each with `start` and `count`, and `retentionDays`. Older events are deleted, so counts before that are too low.

### Live updates

`GET /api/projects/:projectId/stream` is a stream of server-sent events. It sends one message for each change:

```text
data: {"type":"issue.changed","projectId":"…","issueId":"…"}
```

Load the issue again after a message. Messages can be lost, so load everything again after a reconnect. The server ends each stream after 10 minutes, and `EventSource` in browsers then reconnects by itself. Lines that start with `:` only keep the connection open.

### Source maps

Use the [upload command](../packages/sdk/README.md#source-maps) of the SDK to upload. These requests manage the result:

| Request | Answer |
| --- | --- |
| `GET /api/projects/:projectId/source-maps` | `token` with `createdAt`, or `null`. Also `files`, `releases`, `bytes`, `maxBytes` and `retentionDays` |
| `DELETE /api/projects/:projectId/source-maps` | 204. Deletes all source maps of the project |
| `POST /api/projects/:projectId/source-maps/token` | 201 and a new `token`. It is shown only once, and the old one stops working |
| `DELETE /api/projects/:projectId/source-maps/token` | 204. Uploads are no longer possible |

### Alerts

| Request | Body | Answer |
| --- | --- | --- |
| `GET /api/projects/:projectId/alerts` | | An array of all webhooks |
| `POST /api/projects/:projectId/alerts` | `url`, optional `onNew`, `onReturned`, `enabled` | 201 and the webhook |
| `PATCH /api/projects/:projectId/alerts/:alertId` | Any of these fields | The webhook |
| `DELETE /api/projects/:projectId/alerts/:alertId` | | 204 |
| `POST /api/projects/:projectId/alerts/:alertId/test` | | Sends a sample now. `ok`, and `error` with the reason if it failed |

- `onNew`, `onReturned` and `enabled` are `true` if you leave them out. `onNew` or `onReturned` must be `true`.
- The answer also has `id`, `createdAt`, the signing `secret`, and `lastDelivery`: `null`, or the last alert with `reason`, `status` (`PENDING`, `SENT` or `FAILED`), `error` and `createdAt`.
- Turning a webhook off gives up its waiting alerts.
- A project can have 10 webhooks. Tests are limited to 10 a minute, and answer with status 200 also when the receiver failed.

## Errors

Every error of the API has the same format:

```json
{ "error": { "code": "not_found", "message": "Project not found" } }
```

Use the status and `code` in programs. `message` is for people and can change. For `invalid_request` it lists each wrong field, often in several lines.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | A field or parameter is wrong or missing |
| 400 | `invalid_json` | The body is not valid JSON |
| 400 | `invalid_cursor` | The `cursor` is not one that the API gave you |
| 401 | `unauthenticated` | The login is missing or over |
| 401 | `invalid_credentials` | Wrong email or password |
| 401 | `invalid_api_key` | See [Answers](#answers) |
| 403 | `origin_not_allowed` | See [Answers](#answers) |
| 403 | `registration_closed` | The server does not accept new accounts |
| 403 | `too_many_projects` | The account has 20 projects |
| 404 | `not_found` | It does not exist, or it belongs to someone else |
| 409 | `email_taken` | There is an account with this email address |
| 409 | `too_many_alerts` | The project has 10 webhooks |
| 409 | `conflict` | The project was changed at the same moment. Load it and try again |
| 413 | `too_large` | The body is too large: 256 KB for events, 20 KB for the dashboard API |
| 429 | `rate_limited` | Wait as long as `Retry-After` says |
| 500 | `internal_error` | A bug or a failure in DevPulse. The log of the API has the details |
| 503 | `unavailable` | Try again later |

The upload of source maps has its own codes, which the upload command explains.

## Webhooks

DevPulse calls a webhook when an issue is new, or when a resolved issue returns. Add webhooks in the project's settings under "Alerts", or with the [API](#alerts). The address of a Slack or Discord webhook works as it is. Other receivers get a `POST` request with this body:

```json
{
  "text": "New issue in Shop: Error: The cart is empty",
  "content": "New issue in Shop: Error: The cart is empty",
  "allowed_mentions": { "parse": [] },
  "deliveryId": "3c5a1c7e-6f0e-4a39-9d56-0a4b8a1f2e77",
  "test": false,
  "reason": "NEW",
  "project": { "id": "01a2b3fb-0488-705b-904f-2db0b1184693", "name": "Shop" },
  "issue": { "id": "01a2b3fb-0576-7ed3-ba44-713b7f0f91eb", "title": "Error: The cart is empty", "count": 1 },
  "url": null
}
```

| Field | Meaning |
| --- | --- |
| `reason` | `NEW` or `RETURNED` |
| `project`, `issue` | `count` is the number of events when the alert is sent, so it can be more than 1 for a new issue |
| `url` | The issue in the dashboard. `null` if the server has no `DASHBOARD_URL` |
| `test` | `true` for the sample of "Send a test". `issue.id` is then `null`, and `url` leads to the project |
| `deliveryId` | The same as the header `X-DevPulse-Delivery` |
| `text`, `content`, `allowed_mentions` | For Slack and Discord. Special characters are escaped, so use `issue.title` instead |

| Header | Content |
| --- | --- |
| `X-DevPulse-Signature` | `sha256=` and the HMAC-SHA256, in hex, of the timestamp header, a dot and the raw body. The key is the webhook's signing secret |
| `X-DevPulse-Timestamp` | When the request was signed, in seconds since 1970 |
| `X-DevPulse-Delivery` | The id of the alert |

### Check the signature

Anyone who knows the address of your receiver can send requests to it. The signature shows that a request is from DevPulse and was not changed. In the project's settings, "Show signing secret" shows the key beside each webhook.

This receiver runs without other packages. Save it as `receiver.mjs`:

```js
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const secret = process.env.DEVPULSE_WEBHOOK_SECRET;
if (!secret) throw new Error("Set DEVPULSE_WEBHOOK_SECRET");

const MAX_AGE_SECONDS = 5 * 60;
const seen = new Set();

function isFromDevPulse(headers, body) {
  const timestamp = headers["x-devpulse-timestamp"] ?? "";
  // Without this check, someone could record a request and send it again later.
  const age = Math.abs(Date.now() / 1_000 - Number(timestamp));
  if (!(age <= MAX_AGE_SECONDS)) return false;

  const hmac = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
  const expected = Buffer.from(`sha256=${hmac}`);
  const received = Buffer.from(headers["x-devpulse-signature"] ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  // The bytes as they arrived. JSON that was parsed and written again can have another signature.
  const body = Buffer.concat(chunks);

  if (!isFromDevPulse(req.headers, body)) {
    res.writeHead(401).end();
    return;
  }
  // Answer first. DevPulse waits only 5 seconds.
  res.writeHead(204).end();

  const alert = JSON.parse(body);
  if (seen.has(alert.deliveryId)) return;
  seen.add(alert.deliveryId);
  console.log(`${alert.reason}: ${alert.issue.title}`);
});

server.listen(4100, () => console.log("Waiting for alerts on http://localhost:4100"));
```

Start it with the signing secret. Then select "Send a test" beside the webhook:

```sh
DEVPULSE_WEBHOOK_SECRET=your-signing-secret node receiver.mjs
```

The receiver prints `NEW: Alerts from DevPulse will look like this`. In your own receiver, keep the ids that you have seen in a database, or they are forgotten at a restart. With Express, read the body with `express.raw({ type: "application/json" })`, because `express.json()` does not keep the raw bytes.

### Delivery of alerts

- The receiver must answer with a status from 200 to 299 within 5 seconds. DevPulse does not follow redirects and does not read the body of the answer.
- A failed alert is tried 6 times over about two and a half hours. Then it is given up.
- After status 429, the webhook waits as long as `Retry-After` says, but at most an hour at a time. This does not count as a failed attempt during the first 24 hours of the alert.
- Alerts of one webhook are sent at least 2 seconds apart.
- The same alert can arrive twice, with the same `deliveryId`. Each attempt has a new timestamp and signature.

Two server settings matter for alerts:

- `DASHBOARD_URL` adds links to the dashboard.
- `ALERTS_ALLOW_PRIVATE_ADDRESSES` decides whether alerts may call addresses inside the server's own network, such as `localhost`. It is allowed in the development setup, but not in production. There such an alert fails with "The address is not on the public internet", or with "The server name was not found" for a name that only your own network knows, such as `localhost`.
