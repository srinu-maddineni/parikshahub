# ParikshaHub backend

ParikshaHub runs a synthetic recruitment exam from registration through payments, seat assignment, admit cards, scanning, objections, scoring, results and department selection. The local demo includes six candidates across three shifts, one published result revision and working PDF and QR endpoints.

## Start locally

From the repository root, with Docker and the Compose plugin available, run

```sh
docker compose up --build -d
```

PostgreSQL creates the service databases on first boot. The migration container applies versioned Drizzle migrations, creates private object storage and generates a signing key. The demo container seeds the exam through the HTTP APIs. Follow its output with `docker compose logs -f demo`. It exits successfully after the candidate's result is available. Use `docker compose stop` to stop the stack and keep its data.

| Local API | Port | Owns |
|---|---:|---|
| Registry | 4101 | Demo login, applications, fees and objections |
| Seating | 4102 | Centres, allocation, cards, photo changes and QR checks |
| Marking | 4103 | Attendance, images, review, versioned keys, scoring and releases |
| Results | 4104 | Candidate results, history, selection verification and delivery |
| Simulators | 4105 | Gateway, scanning hub, SMS, WhatsApp and department receivers |

Every API exposes `GET /health`. Only the five HTTP ports bind to localhost. All example identities and passwords are local fixtures. The candidate login is scoped to exam `demo` and candidate `demo-001`. The department login is scoped to `demo-dept`.

| Role | Password |
|---|---|
| candidate | demo-candidate |
| admin | demo-admin |
| reviewer | demo-reviewer |
| hub | demo-hub |
| department | demo-department |

To read the demo candidate's result in PowerShell

```powershell
$login = Invoke-RestMethod -Method Post -Uri http://localhost:4101/login -ContentType 'application/json' -Body '{"role":"candidate","password":"demo-candidate"}'
$headers = @{Authorization = "Bearer $($login.token)"}
Invoke-RestMethod -Uri http://localhost:4104/exams/demo/candidates/demo-001/result -Headers $headers
```

The same token can read `GET /exams/demo/candidates/demo-001/card` and download `GET /exams/demo/candidates/demo-001/card.pdf` on port 4102. The status response includes the QR verification path.

## Run the checks

| Purpose | Command |
|---|---|
| Unit tests plus all 18 live scenario checks | `docker compose run --rm tools npm run test:all` |
| Five baseline scenarios | `docker compose run --rm tools npm run scenario -- baseline` |
| One scenario or a subset | `docker compose run --rm -e SEED=17 tools npm run scenario -- 1,4,10` |
| 900,000-candidate allocator replay and capacity checks | `docker compose run --rm tools node --max-old-space-size=4096 tools/scale-allocation.mjs` |
| Result lookup load test | `docker compose run --rm tools npm run load` |
| Bulk PDF benchmark | `docker compose run --rm -e CARD_COUNT=200 tools node tools/card-load.mjs` |
| Add two card replicas | `docker compose up -d --scale cards=3` |
| Follow an individual worker | `docker compose logs -f cards` |

The scenario runner creates a separate synthetic exam each time. The seed controls fixture data and the exam namespace isolates runs. The default live cohort is six. `SCENARIO_SIZE` adjusts the cohort and `WAIT_MS` adjusts polling timeouts. The full-size allocator benchmark exercises the algorithm in memory. Running large end-to-end fixtures also persists their cards, jobs, scans and event history.

## Engineering notes

- [Solution and scenario coverage](docs/solution.md) describes the requirements, policy decisions, checks and remaining limits.
- [HTTP interface](docs/openapi.yaml) describes the service address, authentication, request body and response for each operation.
- [Events, queues and delivery signatures](docs/events.md) gives wire formats and replay rules.
- [Operations and measurements](docs/operations.md) covers scaling, recovery, benchmark results and capacity estimates.

This repository is the local backend deliverable. Public deployment, the React application and the walkthrough video are outside this build.
