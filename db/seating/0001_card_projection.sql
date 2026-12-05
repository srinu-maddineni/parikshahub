CREATE TABLE card_history (
 position bigserial PRIMARY KEY, exam text NOT NULL, id text NOT NULL, centre text NOT NULL,
 shift int NOT NULL, seat int NOT NULL, version int NOT NULL, token text NOT NULL, object_key text
);
CREATE INDEX card_replay ON card_history(exam,id,position DESC);
CREATE TABLE card_view (
 exam text NOT NULL, id text NOT NULL, centre text NOT NULL, shift int NOT NULL,
 seat int NOT NULL, version int NOT NULL, token text UNIQUE NOT NULL, object_key text,
 PRIMARY KEY(exam,id)
);
INSERT INTO card_history(exam,id,centre,shift,seat,version,token,object_key)
 SELECT exam,id,centre,shift,seat,version,token,object_key FROM seats;
INSERT INTO card_view SELECT exam,id,centre,shift,seat,version,token,object_key FROM seats;
CREATE FUNCTION record_card() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO card_history(exam,id,centre,shift,seat,version,token,object_key)
 VALUES(NEW.exam,NEW.id,NEW.centre,NEW.shift,NEW.seat,NEW.version,NEW.token,NEW.object_key);
 INSERT INTO card_view VALUES(NEW.exam,NEW.id,NEW.centre,NEW.shift,NEW.seat,NEW.version,NEW.token,NEW.object_key)
 ON CONFLICT(exam,id) DO UPDATE SET centre=excluded.centre,shift=excluded.shift,seat=excluded.seat,
 version=excluded.version,token=excluded.token,object_key=excluded.object_key;
 RETURN NEW;
END;
$$;
CREATE TRIGGER project_card AFTER INSERT OR UPDATE ON seats FOR EACH ROW EXECUTE FUNCTION record_card();
