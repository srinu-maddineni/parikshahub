# Solution and scenario coverage

The implementation prioritises the data that would be hardest to reconstruct after a failure. A gateway debit has a durable identity, a physical seat has one owner, uploaded bytes have hashes, and every released mark has immutable inputs. HTTP clients can follow one synthetic candidate all the way to a published selection.

## Service boundaries

```mermaid
flowchart LR
  A[Registry and finance] -->|eligible roster| B[(PostgreSQL event broker)]
  B --> S[Seating API and allocation worker]
  S --> C[PDF workers and card history]
  S -->|seat manifest| B
  B --> M[Marking API, scan and score workers]
  H[Scanning hub] --> M
  M --> P[Publication worker]
  P -->|result batches and seal| B
  B --> R[Results API and read database]
  R --> N[Delivery workers]
  N --> V[SMS, WhatsApp, departments]
  A <--> G[Gateway]
  C --> O[(Private S3 objects)]
  M --> O
  R --> D[(Redis cache)]
```

Each of the five services has its own PostgreSQL database and login. A sixth database holds the broker history. PostgreSQL denies a service connection to its neighbours' databases. PostgreSQL, Redis and SeaweedFS run in individual containers. Seven independently scalable worker types use the same application image. The APIs and workers of one service share its database. Marking keeps attendance, accepted image references, keys and scores in one boundary so it can check the publication barrier transactionally.

## Decisions

| Question | Implemented policy and consequence |
|---|---|
| Which payment evidence wins? | An authenticated success is monotonic. A pending query cannot undo it. The debit key is fixed per candidate per exam. Retrying after a timeout reuses that key. Closing the roster rejects unresolved fee orders. Administrative waivers cost zero. |
| Who can register or approve fees? | Candidates can register individually for an open exam and sign in with a salted scrypt password hash. Staff can register batches and approve waivers. Both paths issue exam-scoped candidate tokens. |
| What establishes allocation order? | The registry assigns application order at intake. Scribe candidates have first access to equipped seats, then ground-floor candidates, then standard candidates. Within a group the allocator walks preference rounds, application time and candidate ID. It consumes the least specialised compatible seat. Centre ID, shift and seat number settle physical ties. |
| What if places run out? | The entire proposed allocation fails and the job records the shortage. Waiting or ineligible applicants hold no seat. Each member of a successful closed roster has one seat. When the preference pass leaves a candidate unseated, an alternating-path search moves candidates between compatible pools to complete a feasible assignment. |
| What if a centre cancels? | The allocator keeps unaffected seats, relocates only the displaced candidates within their original shift, and commits the replacements together. Lack of compatible replacement capacity leaves the previous allocation intact for staff intervention. |
| How do files and database transactions agree? | Content hashes identify photos and uploaded chunks. A card version has a stable object key. The worker writes the private object before exposing its reference. A killed worker can leave an unreferenced object and safely repeat the write. QR validity follows the current committed card version. |
| What can the scanner read? | The simulator draws four optical bubbles for each of 150 questions in a real PNG. Immutable manifests bind exam and candidate IDs to a SHA-256 hash. Duplicate identical parts are acknowledged. Conflicting manifests or bytes return 409. Multiple marks enter human review. Invalid bytes are retained in quarantine. |
| How is attendance reconciled? | A higher centre sequence replaces a lower one. Reusing a sequence with different content fails. Scoring requires present attendance. A contradictory absent sheet is flagged and blocks publication until its attendance is resolved. Unrelated sheets continue scoring. |
| How are marks explained? | Raw marks are integer quarter-points. Each key version contains all three papers. SQL calculates population standard deviations over present, accepted sheets. A zero-variance shift receives the overall mean. Rounding to two decimals occurs before ranking. Fewer wrong answers, earlier birth date and candidate ID settle ties. Released records retain the image hash, key and normalisation versions, parameters, and per-question changes from the preceding key. |
| How does selection work? | The brief gives no post preferences, category reservations or department-specific rules. Staff supply ordered seat quotas. The first quota takes the highest-ranked candidates, then the next quota is filled. A new release issues new selection tokens. Departments from either side of the revision receive a notice. |
| When can a revision become visible? | Staff specify a UTC instant and a reason. The marking service requires the whole eligible attendance manifest, every accepted score on the latest final three-shift key, and completed earlier scoring history. The results service checks the exact staged record count. Its clock gate selects the most recent complete release whose time has arrived. Late preparation delays availability. |
| Why this broker? | The dedicated PostgreSQL journal supplies persistent fan-out, transactional append ordering and replay with infrastructure already required locally. Outbox IDs deduplicate retries. Cursor movement and projection updates share a transaction. One serial append path and one cursor per consumer service bound throughput. |
| How are notification conflicts resolved? | A vendor receipt confirms delivery. A missing SMS receipt triggers WhatsApp. The simulated providers honour stable per-channel message keys, including on retries after worker loss. Above 150,000 candidates per revision the remainder are routed directly to WhatsApp. The 30-minute target requires at least 500 confirmed deliveries per second across vendors. |
| What does a correction preserve? | Each revision keeps its own parameters, scores, ranks, issue reason and public opening time. Correcting one shift can change ranks in every shift. The candidate history endpoint exposes prior released revisions and their explanations. |

## Scenario evidence

The numbers refer to the assessment. Run any row with `npm run scenario -- NUMBER` inside the tools service. Checks exercise HTTP APIs, real queues and real object storage. Default live volumes and time intervals are deliberately small. The operations document identifies the separate scale and outage measurements.

| # | Live check | Extent |
|---:|---|---|
| 1 | Gateway debits, times out, reports pending, then repeats success callbacks. The runner checks the ledger, eligibility and single settlement event. | Delayed and reordered messages are replayed immediately. |
| 2 | Two independent exam runs produce identical seat maps. All physical seats and accessibility requirements are checked. | Small live cohorts. The separate 900,000-person planner test checks every seat and the replay hash. |
| 3 | Cancel an occupied centre, retain other cards, invalidate old QR tokens, issue replacements and record one confirmed notice per moved candidate. | Scaled cohort. |
| 4 | Send SIGKILL to a PDF worker after it writes an object and before commit. All cards, PDFs and QR checks finish after automatic restart. | Real process death, scaled cohort. |
| 5 | Replace one photo, reject the old QR, keep the neighbour's card and rebuild the card projection. | The priority queue favours reissues. An in-flight bulk job finishes first. |
| 6 | Poll pending cards and send 100 parallel status requests during generation. | Scaled concurrency. |
| 7 | Interrupt the scanning hub between binary parts, resume from its receipt list and replay simultaneous duplicate batches. Conflicting bytes are rejected. | Real S3 round trip. |
| 8 | A multi-mark image enters review while the rest are scored. Premature publication fails. A reviewer transcribes the image and releases proceed. | Scaled review queue. |
| 9 | Submit the same paid objection repeatedly and concurrently uphold it twice. Assert one ₹100 debit and one credit in the gateway ledger. | Scaled objection volume. |
| 10 | Revise three answers and drop a fourth across three shifts. Compare every score, normalised mark, rank and per-question delta with an independent calculation. Check cross-candidate denials. | All 150 questions on each paper. |
| 11 | Kill a scoring worker mid-revision and complete every score and the subsequent publication. | Real process death, scaled cohort. |
| 12 | Stage a complete result and query every candidate before and at the clock boundary. | Separate outage and lookup benchmarks cover read availability. |
| 13 | Force every SMS in the test to drop, delay WhatsApp receipts, and verify one final delivery per candidate and unique per-channel records. | Deterministic stress of the fallback path. Default simulator drops about 2%. |
| 14 | Correct shift-one statistics, invalidate the old selection, keep both revisions, observe a failed department delivery and recover it. | A real 503 and retry compress the day-long outage. |
| 15 | An older present record follows a newer absence. The contradictory sheet is flagged and remains unscored until a higher-sequence correction. | Order and publication barrier checked. |
| 16 | Corrupt image bytes produce a review item and operator event. The following sheet scores successfully. | Corrupt source preserved. A hub or reviewer can submit a replacement image against its previous hash. |
| 17 | Run v1 and v2 roster producers concurrently through the compatible reader. Inspect both envelope versions and compare seat maps. | An additive compatibility window is exercised with one executable version. |
| 18 | Remove each exam's merit projection inside the rebuild transaction, replay its broker history and compare every candidate's history to its original contents. | Transactional replay checks persisted results directly. |

## Limits and verification

The backend is a single-node local deployment. The 300,000-record rescore recovered from a worker crash and matched the independent scoring calculation. A synthetic release fan-out reached 900,000 recipients in 25 minutes 39 seconds through the local vendor simulators. Full-volume PDF generation and a sustained peak-hour lookup test remain unverified. The test fixtures use generated exam sheets, synthetic photos and simulated vendor receipts. The demo passwords, private network, shared service signing key and non-expiring candidate tokens suit a local review environment. A public deployment needs a separate identity and secrets configuration.

An operator can transcribe an ambiguous image. Checksummed corrupt evidence remains quarantined and blocks the release. This version has no adjudicated replacement-image workflow. The registry accepts eligible applicants' objections by shift and question but does not enforce a filing window or verify that the candidate sat that shift. A failed refund retries with backoff and can reach the finance dead-letter queue. Unknown future event shapes require a compatible reader before replay. Administrative trace, review and delivery listings have bounded output.

Codex generated the implementation, migrations, simulators, documentation and test fixtures. Checks included a TypeScript build, generated allocation sequences, independent mark arithmetic, live worker termination, cross-account access denial, clock-boundary lookups and replay comparisons. The live scenario and benchmark evidence is reproducible with the commands in the README.
