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
CREATE TABLE releases (exam text NOT NULL,revision int NOT NULL,opens timestamptz NOT NULL,reason text NOT NULL,expected int NOT NULL,params jsonb NOT NULL,PRIMARY KEY(exam,revision));
CREATE TABLE marks (exam text NOT NULL,revision int NOT NULL,id text NOT NULL,data jsonb NOT NULL,PRIMARY KEY(exam,revision,id));
CREATE INDEX marks_by_candidate ON marks(exam,id,revision DESC);
CREATE TABLE clocks (exam text PRIMARY KEY, instant timestamptz NOT NULL);
CREATE TABLE delivery (exam text NOT NULL,notice text NOT NULL,id text NOT NULL,channel text NOT NULL,state text NOT NULL,PRIMARY KEY(exam,notice,id,channel));
