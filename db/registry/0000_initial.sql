CREATE TABLE outbox (
 seq bigserial PRIMARY KEY, id uuid UNIQUE NOT NULL, exam text NOT NULL, kind text NOT NULL,
 payload jsonb NOT NULL, trace text NOT NULL, sent boolean NOT NULL DEFAULT false
);
CREATE INDEX outbox_pending ON outbox(seq) WHERE NOT sent;
CREATE TABLE cursor_state (singleton boolean PRIMARY KEY DEFAULT true, position bigint NOT NULL DEFAULT 0);
INSERT INTO cursor_state DEFAULT VALUES;
CREATE TABLE jobs (
 id bigserial PRIMARY KEY, lane text NOT NULL, job_key text NOT NULL, exam text NOT NULL,
 payload jsonb NOT NULL, trace text NOT NULL, priority int NOT NULL DEFAULT 0,
 attempts int NOT NULL DEFAULT 0, state text NOT NULL DEFAULT 'pending',
 due timestamptz NOT NULL DEFAULT now(), error text, UNIQUE(lane,exam,job_key)
);
CREATE INDEX job_pick ON jobs(lane,priority DESC,id) WHERE state='pending';
CREATE TABLE faults (lane text PRIMARY KEY, countdown int NOT NULL, fired int NOT NULL DEFAULT 0);
CREATE TABLE exams (exam text PRIMARY KEY, closed boolean NOT NULL DEFAULT false);
CREATE TABLE applicants (exam text NOT NULL REFERENCES exams, id text NOT NULL, dob date NOT NULL, preferences text[] NOT NULL, need text NOT NULL, applied bigint NOT NULL, photo text NOT NULL, fee text NOT NULL, PRIMARY KEY(exam,id));
CREATE TABLE orders (ref text PRIMARY KEY, exam text NOT NULL,id text NOT NULL,amount int NOT NULL,paid boolean NOT NULL DEFAULT false, refunded boolean NOT NULL DEFAULT false);
CREATE TABLE objections (exam text NOT NULL,id text NOT NULL,shift int NOT NULL,question int NOT NULL,reason text NOT NULL,decision text,ref text UNIQUE NOT NULL REFERENCES orders,PRIMARY KEY(exam,id,shift,question));
