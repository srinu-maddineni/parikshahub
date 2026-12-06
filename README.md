# ParikshaHub

ParikshaHub runs a synthetic recruitment exam from registration through payments, seat assignment, admit cards, scanning, objections, scoring, results and department selection. The local demo includes six candidates across three shifts, one published result revision and working PDF and QR endpoints.

## Project layout

- `frontend/` contains the React portal, its web server, and browser tests.
- `backend/` contains the TypeScript APIs, workers, simulators, unit tests, and command-line tools.
- `db/` contains the PostgreSQL bootstrap script, versioned migrations, and object storage configuration.

Run Docker Compose from the repository root. For local backend development, run `npm ci` and `npm test` from `backend/`.

## Start locally

From the repository root, with Docker and the Compose plugin available, run

```sh
docker compose up --build -d
```

Open the [recruitment portal](http://localhost:5173). **Candidate workspace → Enter demo workspace** opens candidate `demo-001` in the published `demo` exam. **Apply for an exam** registers a new candidate in the separate open `recruitment` exam. Use **Sign in → My account** to return to an individual account. Staff workspaces provide administration, hub attendance and scan uploads, human review, and department selection lists. Credential verification is public.

The React and Vite frontend lives in `frontend/`. Docker serves its production build and proxies API traffic to the five internal services. For UI development, run `npm ci` and `npm run dev -- --port 5174` in that folder with the backend running locally. To run the browser checks against the Compose portal, install the frontend development dependencies, set `BROWSER_EXECUTABLE` to an installed Chromium browser and run `node tests/portal.mjs` from `frontend/`. The check creates a synthetic candidate in the open exam. Run `node tests/exam.mjs` for a separate browser handoff covering seat allocation, attendance, upload, scoring, publication and department verification on a new synthetic exam.

PostgreSQL creates the service databases on first boot. The migration container applies versioned Drizzle migrations, creates private object storage and generates a signing key. The demo container seeds the exam through the HTTP APIs. Follow its output with `docker compose logs -f demo`. It exits successfully after the candidate's result is available. Use `docker compose stop` to stop the stack and keep its data.

| Local API | Port | Owns |
|---|---:|---|
| Registry | 4101 | Demo login, applications, fees and objections |
| Seating | 4102 | Centres, allocation, cards, photo changes and QR checks |
| Marking | 4103 | Attendance, images, review, versioned keys, scoring and releases |
| Results | 4104 | Candidate results, history, selection verification and delivery |
| Simulators | 4105 | Gateway, scanning hub, SMS, WhatsApp and department receivers |

Every API exposes `GET /health`. Only the five HTTP ports bind to localhost. All example identities and passwords are local fixtures. The preset candidate login is scoped to exam `demo` and candidate `demo-001`. The preset department login is scoped to `demo-dept`.

### Individual candidate accounts

Staff open an exam with `PUT /exams/{exam}` on the registry. A candidate calls `POST /exams/{exam}/register` with `id`, `dob`, three distinct district `preferences`, an accessibility `need` and a password of 12–128 characters. Registration returns a bearer token scoped to that exam and candidate. Subsequent logins use `POST /login` with `role` set to `candidate` and the same `exam`, `id` and `password`. New applications owe the fee. Staff can approve a waiver through `PUT /exams/{exam}/candidates/{id}/waiver` before a payment order exists.

An admin can issue an exam-specific department credential with `POST /exams/{exam}/departments/{dept}/token`. The department uses that token to read its own selection list.

### Demo logins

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

This repository includes the local frontend, backend, workers and simulators. The public deployment URL and walkthrough video are pending.
