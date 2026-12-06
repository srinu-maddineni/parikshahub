# Events and queues

## Transport

A committed domain transaction writes an outbox record containing a UUID, exam, kind, payload and trace ID. A relay takes a transaction-scoped lock in the service database and selects up to 100 pending records. It appends them to a separate PostgreSQL broker under a single append lock. Unique event UUIDs make an append retry idempotent. Only after the broker commit does the relay mark its local rows sent.

Broker envelopes contain `position` (monotonic bigint), `id` (UUID), `source`, `exam`, `kind`, `version` (integer), `payload` (JSON) and `trace`. A consumer reads a bounded ordered batch after its durable cursor. Handling the batch and advancing the cursor commit in the same domain transaction. Service databases retain outbox history. Trace headers are available through the per-exam events endpoint.

| Kind | Source → consumer | Payload |
|---|---|---|
| payment.settled | Registry → audit | `ref, amount` in paise |
| objection.refunded | Registry finance → audit | `ref` |
| roster.batch | Registry → seating | v1 has `rows[]`. Each row has `id,dob,preferences,need,applied,photo`. v2 adds `schemaVersion:2,applicants[],count` and retains the old rows field during rollout. |
| roster.closed | Registry → seating | `count` of eligible applicants |
| seats.assigned | Seating → marking | `rows[]` containing candidate `id,shift,dob` |
| seats.closed | Seating → marking | `count` in the allocated cohort |
| card.reissued | Card worker → results delivery | `id,version` |
| sheet.replaced | Marking → operator audit | Candidate ID, previous manifest hash and replacement image hash |
| sheet.flagged | Scan worker → operator audit | `id,reason,state`; the marking review endpoint lists the actionable item |
| key.versioned | Marking → audit | `version,final,reason`; key rows remain immutable |
| result.batch | Publisher → results | `revision,rows[]`; every row includes candidate ID, rank, marks, image hash, key version, normalisation version, question deltas and selection |
| result.sealed | Publisher → results | `revision,opens,count,reason,params`; the reader verifies the staged count before accepting the seal |

All listed events use wire version 1 except the two supported roster representations. Unknown event kinds are ignored. A failing recognised event keeps its consumer cursor in place, with a logged error and a one-second retry. Staff must resolve incompatible data before that consumer can proceed. The worker dead-letter mechanism below applies to jobs.

## Worker queues

| Lane | Owner | Job key within exam | Work |
|---|---|---|---|
| finance | Registry | refund/order reference | Issue and persist the uniquely keyed credit |
| allocator | Seating | initial or cancel/centre | Compute and commit the entire seat change |
| cards | Seating | candidate/card version | Fetch current portrait, generate private PDF, update QR status |
| scans | Marking | candidate | Reassemble immutable parts, verify hash, decode or quarantine |
| scores | Marking | candidate/key version/attendance sequence | Score an eligible sheet with unique candidate/key output |
| publisher | Marking | revision | Check final coverage, normalise all shifts, rank, stage and seal |
| delivery | Results | notice/channel/batch for new result releases, notice/recipient for older jobs | Await opening time, send or retry candidate and department messages |

Workers claim one job with `FOR UPDATE SKIP LOCKED`. The row stays locked until side effects and completion commit. Database disconnect releases the lock after process death. Jobs are unique by lane, exam and key. Failed work rolls back to a savepoint. After eight failed attempts the row is dead. Delays double from one second up to a minute. Staff can inspect counts and requeue dead jobs via the owning service. A vendor throttle, future publication, delayed receipt or temporary department outage reschedules the same durable job without consuming its failure budget. Reissued cards have priority 10, changed photos priority 20 and bulk cards priority zero. Card, scan, score and delivery workers each run three concurrent jobs by default. Set WORKER_CONCURRENCY from 1 to 6 per process. New notification jobs group at most 100 SMS recipients or 250 WhatsApp recipients. Each recipient keeps its own idempotency key and receipt.

Admit-card changes also append a service-local issuance history and update the card/QR lookup table in the seat transaction. Rebuilding that table from issuance history locks out competing projection writes until the replacement commits. Merit reconstruction reads the retained broker journal up to the committed cursor and atomically replaces only the requested exam. Replays suppress notification side effects.

## Department receiver

The sender POSTs UTF-8 JSON containing `exam`, `department`, `revision`, `event` (selection.revised) and `notice` (result/revision). The `X-Signature` header contains the lowercase hex HMAC-SHA256 of the exact compact JSON body with the department-specific key. The local simulator derives the key as base64url HMAC-SHA256 of the string `department/<department ID>` under the generated signing secret. A real recipient would receive its own key through a private provisioning channel.

A receiver verifies the signature in constant time, verifies its department ID and records the exam/revision idempotency key in the same transaction as acceptance. Return 204 for a successfully stored message or harmless replay. The local receiver returns 503 while the fault switch is active. A consumer that needs the current selected candidates calls the department read endpoint with its scoped identity. Removed departments also receive a revision notice.

A caller can pass `X-Trace-Id` on any API request. The API echoes it, generated jobs and events carry it, and calls to simulators propagate it. Administrative event listings expose headers without exposing prerelease marks.
