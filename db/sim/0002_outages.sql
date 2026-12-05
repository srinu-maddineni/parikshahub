CREATE TABLE outage_observations (
 exam text NOT NULL, department text NOT NULL, revision int NOT NULL, attempts int NOT NULL,
 PRIMARY KEY(exam,department,revision)
);
