# Local operations and capacity

## Deployment

Docker Compose starts five HTTP APIs, seven worker types, PostgreSQL 16, Redis 7 and a private SeaweedFS S3 service. One-shot containers migrate and seed the system. Named volumes persist PostgreSQL, S3 objects and the installation signing key. Redis holds disposable immutable result entries. A service can serve committed local data if the broker is temporarily unavailable. Its outbox catches up afterwards.

The host exposes the API ports on loopback. Database and object-store ports are internal. All demonstration credentials in Compose refer to this isolated stack. The local deployment carries no cloud service charge.

## Measurements

The following runs used a single local Docker Desktop installation, one replica per service and worker, synthetic inputs and the default PostgreSQL pool limit of 12 per application process. Benchmarks are short, with no external network or SMS provider involved.

| Workload | Observed result |
|---|---|
| Allocate 900,000 candidates over 450 centres, 30 districts and three shifts | 1.98 s for the in-memory plan. Reverse-input replay took 2.19 s and produced identical assignments. Both runs checked all physical seats and accommodations. |
| End-to-end generation of 200 private PDF cards | 4.00 s from registration to completion. Seats were available after 0.56 s. The single-worker run averaged 49.9 completed cards/s including setup. |
| Lookup while the marking API, scoring worker and publisher were stopped | The results API completed all 4,000 authenticated lookup requests with zero errors. The stopped components were restarted after measurement. |

The allocator's replay fingerprint was `d746adbd5e3156514debec7c82ed254abbd4508e12e799cdc6728275f073c24c`. The allocation benchmark excludes PostgreSQL writes, outbox traffic and card rendering.

**Result lookup from inside the Compose network**

| Concurrent clients | Requests | Requests/s | p50 (ms) | p95 (ms) | p99 (ms) |
|---:|---:|---:|---:|---:|---:|
| 1 | 1,000 | 495 | 1.81 | 3.27 | 4.37 |
| 8 | 1,000 | 1,847 | 3.92 | 6.71 | 12.16 |
| 32 | 1,000 | 2,237 | 12.01 | 20.55 | 74.40 |
| 64 | 1,000 | 2,589 | 19.65 | 60.68 | 84.78 |

Each client repeatedly looked up the same released candidate. Redis could keep the record hot. Every request still authorised the bearer token and checked the current revision and publication time against the read database. Tail latency grew sharply above eight concurrent clients. A separate Windows-host run against the published loopback ports observed 854, 896 and 883 requests/s at concurrency 8, 32 and 64, respectively. These measurements include different client paths and runtime conditions. A production capacity claim would require a larger candidate working set, multiple hosts, cold data, network failures and sustained traffic.

To repeat the scoring outage check on the local project

```sh
docker compose stop marking scores publisher
docker compose run --rm --no-deps tools npm run load
docker compose start marking scores publisher
```

## Exam-day demand

| Demand | Operational consequence |
|---|---|
| 900,000 card downloads in 48 hours | Average 5.21 downloads/s. Generate ahead of time, use versioned private objects and keep QR checks on the authoritative card projection. Downloads currently pass through the authorised API. The small PDF benchmark measures generation and does not predict download bandwidth. |
| 2,000,000 lookups in the first hour | Average 556 lookups/s with bursts above it. Stage every candidate before the opening instant. Keep the signing key, read database and cache on the result-serving path. Measure pool wait and p99 before adding API replicas. |
| 900,000 notifications in 30 minutes | At least 500 deliveries/s. SMS at 100/s can accept at most 180,000 within the window. This implementation assigns up to 150,000 ranks to SMS-first and routes remaining candidates to WhatsApp. Unconfirmed SMS also uses WhatsApp. The local system has no measured 30-minute guarantee. |
| 200,000 scan images in an eight-hour night | Roughly seven images/s on average, with reconnect bursts. Hub checkpoints, hash-addressed chunks and separate scan/score workers allow uploads to resume. The per-exam scan transaction lock, S3 request latency and database I/O warrant measurement at a larger working set. |

The short card benchmark exercised the entire path. At larger scale, the allocation transaction retains a full in-memory roster and commits seat rows, card histories and jobs together. Provision memory, write-ahead-log space and disk accordingly. Publication stages a temporary cohort table, ranks it, and commits all result events for the revision together. Both are deliberate transaction-size limits in this version.

## Scaling and recovery

- Scale card work with `docker compose up -d --scale cards=3`. Scans and scores have separate lanes and can be scaled the same way. A PostgreSQL row lock prevents two live workers from owning one job. A dead process releases its uncommitted work on disconnect.
- Inspect `GET /exams/{exam}/jobs` on the owning service. Watch pending jobs, dead jobs, error text and completion counts. Correlate traces in `GET /exams/{exam}/events?trace=...` with `docker compose logs`. A growing outbox or an unmoving consumer cursor indicates broker or consumer trouble.
- Alert on a nonzero dead finance or publisher queue, missing final scores near the opening minute, a corrupt-sheet event, an absent-sheet contradiction, or unconfirmed delivery backlog approaching its deadline. These are operator criteria. The repository implements the counters and review endpoints and expects the operator to supply alert routing.
- Resolve the underlying cause before calling `POST /exams/{exam}/retry`. The same gateway reference, image digest, score uniqueness key and vendor delivery key survive replay. A repeated success cannot debit or refund a second time.
- A department 503 reschedules delivery durably. The simulator can hold the receiver offline with `departmentDown`. The outages endpoint records failed attempts. Candidate lookups and unrelated deliveries continue.
- Replay merit data with the results service's `POST /exams/{exam}/rebuild`. Replay QR and card status with seating's `POST /exams/{exam}/rebuild-cards`. Back up the broker, state databases, private objects and signing key together. Redis can be repopulated from the results database.
- A single-node PostgreSQL failure stops all database-backed services. SeaweedFS has a single local volume server. Multi-zone failover, backup restoration drills, retention policies and real credentials are outstanding production work.

## Cost model

For an illustrative exam month, assume three application hosts at USD 40/month, USD 90 for PostgreSQL, USD 20 for cache, USD 20 for storage and backups, and USD 30 for egress. Those assumptions give **USD 280/month before messaging**. They are planning inputs without a provider quotation. Messaging adds SMS attempts × the contracted SMS price plus WhatsApp sends × the contracted WhatsApp price. At 900,000 candidates, a 150,000-message SMS allocation with 2% unconfirmed would require roughly 753,000 WhatsApp sends. Contracted regional rates and the final file sizes dominate the remaining uncertainty.

## Local fan-out benchmark

Run `docker compose run --rm tools node tools/scale-delivery.mjs 900000` on a disposable local installation. The benchmark stages synthetic merit events, waits for the release to reach the read model, advances the publication clock and checks distinct delivered recipients and vendor receipts. The measured run reached 900,000 recipients in 1,539 seconds from clock advancement. This measures notification processing with simulated providers.
