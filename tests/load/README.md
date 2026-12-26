# Load tests

Measures how much DevPulse can handle, on the containers of `deploy/`. The load tests have their own Compose project `devpulse-loadtest`, with its own data, images and port 8091. The development services are not touched.

Requires Docker with Compose 2.24.4 or later, Node.js 24.16 or later, at least 10 CPUs, and about 15 GB of free disk space. Close other heavy programs, and do not run this on a server that people use. `load:down` keeps the image `node:24.24.0-trixie-slim` and Docker's build cache, and on Windows the disk file of Docker Desktop does not shrink by itself.

## Use

Run these commands in the root of the repository.

```sh
npm run load:up                          # start, as an approximation of a small server
npm run load -- ingest                   # one scenario, see below
npm run load:down                        # remove the containers, volumes and images
```

| Command | What it measures |
| --- | --- |
| `npm run load -- ingest` | Events sent at rising rates to 360 projects, until the API falls behind. `--rates 100,500 --seconds 20 --repeat 3` |
| `npm run load -- worker` | How fast a backlog of 10,000 events empties: one issue, 1,000 issues, and a new issue each time. `--events 5000 --repeat 3` |
| `npm run load -- fairness` | The delay in quiet projects while one project or account sends as much as it can. `--seconds 40` |
| `npm run load -- streams` | 300 live streams on one project with about 15 changes a second. `--streams 500 --rate 100` |
| `npm run load -- streams --streams 0 --viewers 50` | 50 open project pages that reload like the dashboard does. `--big` opens the large project |
| `npm run load:seed` | Adds a project with 100,000 issues and 2 million events, and a smaller one. The scenarios below need it. Works once after each `load:down`. `-- --issues 5000 --events 100000` |
| `npm run load -- dashboard` | Lists, filters, search and charts of the large project. `--explain` prints the query plans of what takes over 40 ms |
| `npm run load:up -- --retention-days 25`, then `npm run load -- retention` | The hourly cleaning. The seeded events are up to 29 days old |
| `npm run load -- deletion` | Deletes the large project |

`npm run load:up` can be repeated with other options and keeps the data:

| Option | Meaning |
| --- | --- |
| `--size small` (default) | All containers of DevPulse share 2 CPUs. Memory limits: API 1,536 MB, PostgreSQL 1,024, worker 512, Redis 512, web 128 |
| `--size large` | They share 8 CPUs. API 1,536 MB, PostgreSQL 3,072, worker 1,024, Redis 1,024, web 256 |
| `--workers 2`, `--apis 2` | More processes |
| `--fsync everysec` | Redis writes to disk once a second. Faster, but a crash can lose the events of the last second |

Each run also writes all its numbers to `results/`, which is not committed.

## How it works

- **The generator** is a container in the same network, on 2 CPUs of its own. It sends at a fixed rate, also when the server is slow, and counts the time from the moment at which a request was due.
- **Visible** is the time from sending an event until its live update arrives, which happens after the event was saved. Four projects that get no other events measure it, one event at a time in each. When events wait for a long time, there are few samples, so look at the highest value.
- **Missing** compares the ids of all accepted events with the database after the queue is empty.
- **Limits.** DevPulse accepts 1,000 events a minute from one address and for one project, and has a daily amount for each account. No code is changed to get around this:
  - 400 projects in 20 accounts share the load.
  - `TRUSTED_PROXIES=private_ranges` makes the web server believe the addresses in the generator's `X-Forwarded-For` header. The generator uses 5,000 made-up ones from 198.18.0.0/15, a range reserved for such tests.
  - `INGEST_DAILY_MB` is set very high.
  - The `worker` scenario puts events straight into the queue, with the application's own code, because 10,000 events of one project would take 10 minutes to send.

## Results of 2026-12-27, after two changes

The results of the day before, further down, led to two changes. At most 3 charts are now calculated at once, and equal requests that wait share one result. The worker saves 20 events at once instead of 10, and each process may use 20 database connections instead of 10.

Same computer, small, one API process and one worker, two runs of each scenario:

| | Before | After |
| --- | --- | --- |
| 50 pages of the large project: chart p50 | 3.4 s | 0.2-0.3 s |
| The same: issue list p50 | 1.5-2.0 s | 12-42 ms |
| The same: failed page requests | 20-27 | 0 |
| The same: refused events | 165 of 1,500 in one run | 0 |
| Worker, 1,000 issues | 528-547/s | 733-776/s |
| Worker, a new issue each time | 492-509/s | 702-714/s |
| Worker, one issue | 336-342/s | 348-352/s |
| 500 events/s: highest time until visible | 3.4 s | 142-157 ms |
| 750 events/s: highest time until visible | 11.3-12.7 s | 3.5-4.1 s |

Saving now keeps up until at least 500 events a second, and falls behind at 750. No event was missing. The other scenarios were not repeated.

## Results of 2026-12-26

At version `857f098`, on a desktop with an AMD Ryzen 7 9800X3D (16 threads) and 64 GB, Windows 11, Docker Desktop with WSL 2.

**This only approximates a small server.** The 2 CPUs are fast desktop threads, and the disk is a virtual one. Writing one value to Redis, including the flush to disk, took 2.2 ms (median) without other load. Most limits below depend on this time, so measure again on the real server.

### Ingest, small, one API process and one worker

Each rate ran for 20 seconds, three times (500, 1,500 and 2,000 once). Ranges are the lowest and the highest run.

| Events/s sent | Accepted/s | Answer p50 ms | p95 | p99 | Visible p50 ms | Highest | Longest queue | CPUs used |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 100 | 100 | 25-26 | 38-41 | 45-47 | 39-42 | 76-180 | 5-9 | 0.7-0.8 |
| 250 | 250 | 29-33 | 39-45 | 45-60 | 53-62 | 96-146 | 14-29 | 1.1 |
| 400 | 399 | 35-39 | 48-55 | 57-67 | 79-185 | 203-343 | 64-128 | 1.4 |
| 500 | 499 | 37 | 62 | 77 | 651 | 3,426 | 1,684 | 1.5 |
| 750 | 748-749 | 39-46 | 65-78 | 91-107 | 1,900-2,600 | 11,300-12,700 | 6,900-7,900 | 1.5 |
| 1,000 | 998 | 46-51 | 96-134 | 139-172 | 3,000-4,400 | 19,000-20,800 | 12,600-13,000 | 1.6 |
| 1,250 | 1,244-1,246 | 69-77 | 138-309 | 168-918 | 4,100-5,800 | 29,900-30,900 | 17,800-18,500 | 1.6-1.7 |
| 1,500 | 1,360 | 1,625 | 2,163 | 2,294 | 3,508 | 33,835 | 23,589 | 1.7 |
| 2,000 | 1,455 | 4,452 | 7,268 | 7,493 | 9,472 | 42,377 | 31,820 | 1.8 |

- Saving keeps up until about 400 events a second. Above that, events wait in the queue, which emptied at 510 to 575 a second.
- Accepting keeps up until about 1,250 a second.
- 1.06 million events were accepted in all runs of all scenarios, in both sizes. **None was missing.**

The large size was not faster with one process of each: saving fell behind between 400 and 500 a second, and accepting at 1,200 to 1,500. In one of three runs at 500 a second, answers took up to 5.1 seconds. The cause was not found.

| Large, changed setting | Result |
| --- | --- |
| None, at 1,000/s | Answer p50 38-44 ms, visible after up to 17-22 s |
| 2 workers and 2 API processes | 500/s without a queue. 2,000/s accepted with p99 170 ms, and the queue emptied at 1,037/s |
| `--fsync everysec` | At 1,000/s answer p50 4.6 ms. 2,000/s accepted. The queue emptied at 770-842/s |

### Worker: a backlog of 10,000 events

Events a second. Each cell shows the lowest and the highest run.

| Setting | One issue | 1,000 issues, 100 projects | New issue each time |
| --- | --- | --- | --- |
| Small, 1 worker (3 runs) | 336-342 | 528-547 | 492-509 |
| Small, 2 workers (2) | 310-312 | 663-696 | 573-595 |
| Small, 1 worker with 30 instead of 10 events at once (2) | 298-304 | 712 | 607-618 |
| Large, 1 worker (3) | 215-237 | 355-391 | 369-400 |
| Large, 2 workers (2) | 219-224 | 707-712 | 683-691 |
| Large, 3 workers (2) | 202-205 | 946-972 | 928-936 |
| Large, `--fsync everysec` (1) | 444 | 795 | 699 |

The third row used a temporary image with two changed numbers: `concurrency` in `workers/index.ts` and the size of the connection pool in `lib/prisma.ts`. Large was slower than small with one worker. The runs were at different times, and the time of a disk flush changes, so compare only rows of one size.

### Should counters be collected in Redis?

**No, not at the present limits.** Events of one issue do wait for each other: 71 to 89% of the active database sessions waited for the row. Still, the slowest run saved 202 events a second of one issue. An issue belongs to one project, and a project can send 1,000 events a minute, which is 17 a second. That is a twelfth of the slowest run. The question returns if the limit for one project is raised to more than about 10,000 a minute.

### Fairness, `--seconds 40`

Highest time until an event of a quiet project was visible. Three runs: two large, one small. Shorter runs give fewer samples, and can miss the highest value.

| Meanwhile | Highest |
| --- | --- |
| Nothing | 49-77 ms |
| One project sends 1,000 events at once | 2.1-2.8 s |
| One project sends 200 a second, of which 7 in 8 are refused | 98-134 ms |
| One account sends 20,000 events at once from 20 projects | 20-25 s |

The queue has one order for all projects, so a quiet project waits until everything before it is saved.

### Dashboard, 100,000 issues and 2 million events

Median of 20 requests, in ms. Two runs on small and one on large.

| Request | Small | Large |
| --- | --- | --- |
| Issue list, also 15 days back, by status, or by a common environment | 3-4 | 3-4 |
| Filter by an environment that no issue has | 43-44 | 45 |
| Search, many matches | 3 | 3 |
| Search, one match or none | 85-108 | 61-71 |
| List of environments | 59-72 | 46 |
| Event list of an issue with 106,891 events, also 15 days back | 3 | 3 |
| Chart of that issue, 30 days | 31-33 | 30 |
| Project chart, 24 hours | 155-157 | 108 |
| Project chart, 7 days | 229-232 | 164 |
| Project chart, 30 days | 499-517 | 367 |
| Project chart, 30 days, 8 at a time | 2,873-2,968 | 971 |

`--explain` shows why the project charts are slow. For each of the 100,000 issues, PostgreSQL looks up its events in the index, and then it sorts all of them (2 million for 30 days) on disk.

### Open project pages and live streams, small

A page loads the issue list at most once a second while events arrive, and the 24 hour chart at most every 5 seconds.

| Open | Result |
| --- | --- |
| 300 streams on one project, 100 events/s elsewhere (2 runs) | A change reached all streams with p50 44 ms and p99 63 ms. None ended early |
| 500 streams (1 run) | p50 46 ms, p99 64 ms |
| 50 pages of a project with about 150,000 events | List p50 12 ms, chart p50 79 ms |
| 200 pages of that project | List p50 1.1 s, chart p50 1.3 s |
| 10 pages of the large project | List p50 11 ms, chart p50 824 ms |
| 50 pages of the large project (2 runs) | List p50 1.5-2.0 s, chart p50 3.4 s. 20 to 27 page requests failed. **In one run, 165 of 1,500 events were refused with status 503** |
| The same on large (1 run) | List p50 11 ms, chart p50 423 ms, nothing failed |

Events are refused because the charts occupy all 10 database connections of the API. Ingest needs one when the API key of a project was not used in the last minute, and gives up after 3 seconds. The load here has many projects with few events each, so this happens more often than usual.

### Cleaning and deletion, small

| Work | Time | Highest time until an event of another project was visible |
| --- | --- | --- |
| Hourly cleaning of 304,340 events | 40 s (7,614/s) | 74 ms |
| Hourly cleaning of 82,782 events, with a smaller database | 11 s (7,700/s) | 98 ms |
| Deleting the large project, about 1.7 million events | 267 s, in one request | 881 ms |
| Deleting a project with 344,811 events | 20 s | 990 ms |

### Is a server with 2 CPUs and 4 GB enough?

Yes for up to about 400 events a second, if nobody has a very large project open. All containers together used at most 1.1 GB during ingest, and PostgreSQL alone at most 756 MB during the dashboard runs. Redis grew by about 1.4 KB for each waiting event. CPU is not the first limit: at 500 events a second, 1.5 of 2 CPUs were in use and events already waited.

Not measured: a real server, runs longer than 40 seconds, events larger than about 1.4 KB, source maps, alerts, many logins, and load while Redis rewrites its file.
