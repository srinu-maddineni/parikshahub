CREATE INDEX delivery_due ON jobs(lane,priority DESC,due,id) WHERE state='pending';
