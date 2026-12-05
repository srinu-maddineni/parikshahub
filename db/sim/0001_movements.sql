CREATE TABLE movements (
 ref text NOT NULL REFERENCES payments(ref), kind text NOT NULL CHECK(kind IN ('charge','refund')),
 amount int NOT NULL CHECK(amount>0), recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(ref,kind)
);
INSERT INTO movements(ref,kind,amount) SELECT ref,'charge',amount FROM payments;
INSERT INTO movements(ref,kind,amount) SELECT ref,'refund',amount FROM payments WHERE refunded;
