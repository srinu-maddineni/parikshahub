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
CREATE TABLE rosters (exam text PRIMARY KEY, expected int, allocated boolean NOT NULL DEFAULT false);
CREATE TABLE candidates (exam text NOT NULL,id text NOT NULL,dob text NOT NULL,preferences text[] NOT NULL,need text NOT NULL,applied bigint NOT NULL,photo text NOT NULL,PRIMARY KEY(exam,id));
CREATE TABLE centres (exam text NOT NULL,id text NOT NULL,district text NOT NULL,shift int NOT NULL,capacity int NOT NULL,ground int NOT NULL,scribe int NOT NULL,cancelled boolean NOT NULL DEFAULT false,PRIMARY KEY(exam,id,shift),CHECK(capacity>=ground AND ground>=scribe AND scribe>=0));
CREATE TABLE seats (exam text NOT NULL,id text NOT NULL,centre text NOT NULL,shift int NOT NULL,seat int NOT NULL,version int NOT NULL DEFAULT 1,token text NOT NULL UNIQUE,object_key text,PRIMARY KEY(exam,id),UNIQUE(exam,centre,shift,seat),FOREIGN KEY(exam,centre,shift) REFERENCES centres(exam,id,shift));
