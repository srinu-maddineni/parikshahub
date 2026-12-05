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
CREATE TABLE payments (ref text PRIMARY KEY,amount int NOT NULL,refunded boolean NOT NULL DEFAULT false);
CREATE TABLE messages (k text PRIMARY KEY,channel text NOT NULL,delivered boolean NOT NULL,receipt_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE settings (exam text PRIMARY KEY,options jsonb NOT NULL);
CREATE TABLE throttles (second bigint PRIMARY KEY,used int NOT NULL);

