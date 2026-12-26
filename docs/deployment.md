# Deployment

The files in `deploy/` run the whole system on one machine that has Docker with Compose 2.24.4 or later. Run the commands on this page in `deploy/`, in a POSIX shell such as Git Bash on Windows.

## Install

1. `cp .env.example .env`, then fill in the two passwords. The file says how to generate them.
2. `docker compose up -d --build`
3. Open http://localhost:8080 and create your account.
4. If strangers can reach the server, set `ALLOW_REGISTRATION=false` in `.env` and run `docker compose up -d`. Otherwise anyone can create an account.

This starts PostgreSQL, Redis, the API, the worker and a web server (Caddy), which serves the dashboard and passes `/api` on to the API. Database migrations run before the API and the worker start. Only the web server can be reached from outside the containers, and by default only from the same machine.

## Settings

`.env.example` describes all settings, such as how long events are kept, how much each account may send, and whether alerts may call private addresses. After a change in `.env`, run `docker compose up -d`.

## HTTPS

Browsers send the session cookie only over HTTPS. Chromium makes an exception for `http://localhost` and `http://127.0.0.1`. With any other `http://` address, logging in does not work. There are two ways to add HTTPS:

- **The included web server does it.** Point a domain at the machine and open ports 80 and 443. In `.env`, set `DASHBOARD_URL=https://devpulse.example.com` and remove the `#` from the two `COMPOSE_` lines. Caddy then gets the certificate from a public authority by itself and renews it. This was tested with `https://localhost`, for which Caddy makes its own certificate, but not yet with a public domain.
- **Your own proxy does it** and passes everything on to port 8080. Set `DASHBOARD_URL` to the public address and `TRUSTED_PROXIES` to the address of the proxy, or rate limits treat all visitors as one. A proxy on the same machine has the address that this command prints: `docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' devpulse-production_default`. The proxy must add the visitor's address to `X-Forwarded-For`, and allow requests of 30 MB for source maps (nginx: `client_max_body_size 30m`).

## Upgrade

Make a backup, get the new version of this repository, and run `docker compose up -d --build`. New migrations are applied first. The data stays in its volumes. `docker compose down` keeps them too, but `docker compose down -v` deletes them.

## Backup and restore

```sh
docker compose exec -T postgres pg_dump -U devpulse -Fc devpulse > devpulse.dump
```

The backup holds everything except what is only in Redis: logins, and events that were accepted but not saved yet. To restore it, also on a new machine with a filled in `.env`:

```sh
docker compose up -d --wait postgres
docker compose stop api worker
docker compose exec -T postgres dropdb -U devpulse --if-exists --force devpulse    # deletes the current data
docker compose exec -T postgres createdb -U devpulse devpulse
docker compose exec -T postgres pg_restore -U devpulse -d devpulse --exit-on-error < devpulse.dump
docker compose up -d --build
```

## Without Compose

The images also run on a hosting service with its own PostgreSQL and Redis. `docker compose build` creates them:

| Image | Command | Settings |
| --- | --- | --- |
| `devpulse-migrate` | the default. Run it once before each new version | `DATABASE_URL` |
| `devpulse-app` | the default, for the API on port 3000 | `DATABASE_URL`, `REDIS_URL`, `DASHBOARD_URL`, `TRUST_PROXY_HOPS=1` |
| `devpulse-app` | `node dist/worker.js` | `DATABASE_URL`, `REDIS_URL`, `DASHBOARD_URL` |
| `devpulse-web` | the default, on port 8080 | `API_ADDRESS` such as `api:3000`, and `TRUSTED_PROXIES` with the addresses of the service's own proxy, or `private_ranges` if they are not known |

- Only `devpulse-web` may be public. With `TRUST_PROXY_HOPS=1` the API believes the visitor's address that this image passes on.
- With `private_ranges`, a visitor whose own address is private can get around the rate limits per address. Public visitors cannot.
- `?sslmode=verify-full` at the end of `DATABASE_URL` turns on TLS. If the certificate is from a private authority, `NODE_EXTRA_CA_CERTS` must name a file with the authority's certificate.
- Redis must not evict keys (`maxmemory-policy noeviction`) and must keep its data over a restart (`appendonly yes`), or accepted events are lost.
- Give each container at least 10 seconds to stop.

## Restarts

Accepted events are not lost by a restart or crash. See [Guarantees](architecture.md#guarantees). During a restart of the API, requests wait for up to 10 seconds. After a crash of the worker, the events it was working on are saved after about a minute.
