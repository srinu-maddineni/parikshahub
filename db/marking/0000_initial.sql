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
CREATE TABLE rosters (exam text PRIMARY KEY, expected int, last_release int NOT NULL DEFAULT 0);
CREATE TABLE candidates (exam text NOT NULL,id text NOT NULL,shift int NOT NULL,dob date NOT NULL,attendance text,attendance_seq int NOT NULL DEFAULT -1,PRIMARY KEY(exam,id));
CREATE TABLE batches (exam text NOT NULL,id text NOT NULL,manifest jsonb NOT NULL,PRIMARY KEY(exam,id));
CREATE TABLE sheets (exam text NOT NULL,id text NOT NULL,hash text NOT NULL,parts int NOT NULL,object_key text,answers text,state text NOT NULL DEFAULT 'uploading',reason text,PRIMARY KEY(exam,id));
CREATE TABLE parts (exam text NOT NULL,id text NOT NULL,part int NOT NULL,hash text NOT NULL,PRIMARY KEY(exam,id,part),FOREIGN KEY(exam,id) REFERENCES sheets);
CREATE TABLE keys (exam text NOT NULL,version int NOT NULL,final boolean NOT NULL,papers jsonb NOT NULL,reason text NOT NULL,PRIMARY KEY(exam,version));
CREATE TABLE scores (exam text NOT NULL,id text NOT NULL,version int NOT NULL,hash text NOT NULL,quarters int NOT NULL,wrong int NOT NULL,points jsonb NOT NULL,PRIMARY KEY(exam,id,version));
CREATE TABLE releases (exam text NOT NULL,revision int NOT NULL,version int NOT NULL,opens timestamptz NOT NULL,reason text NOT NULL,params jsonb NOT NULL,PRIMARY KEY(exam,revision));
