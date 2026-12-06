CREATE TABLE candidate_accounts (
  exam text NOT NULL,
  id text NOT NULL,
  salt text NOT NULL,
  hash text NOT NULL,
  PRIMARY KEY (exam,id),
  FOREIGN KEY (exam,id) REFERENCES applicants(exam,id)
);
