-- Sessions: a set number of players, and the next 5 places start once all of them have finished.
-- Challenges are now numbered "0001", "0002", … instead of dated by calendar day.
ALTER TABLE groups ADD COLUMN IF NOT EXISTS players INTEGER NOT NULL DEFAULT 4;

-- Existing sessions are for the people already in them.
UPDATE groups g SET players = GREATEST(2, (SELECT COUNT(*) FROM members m WHERE m.group_id = g.id));

-- Renumber the old daily sets in order, per session.
CREATE TEMP TABLE keymap AS
SELECT group_id, date AS old, lpad((dense_rank() OVER (PARTITION BY group_id ORDER BY date))::text, 4, '0') AS new
FROM (SELECT DISTINCT group_id, date FROM rounds WHERE date LIKE '____-__-__') d;

UPDATE rounds r SET date = k.new FROM keymap k WHERE r.group_id = k.group_id AND r.date = k.old;
UPDATE guesses g SET date = k.new FROM keymap k WHERE g.group_id = k.group_id AND g.date = k.old;
UPDATE days d SET date = k.new FROM keymap k WHERE d.group_id = k.group_id AND d.date = k.old;
-- A revealed day with no rounds can't exist, but drop any old-style leftovers to be safe.
DELETE FROM days WHERE date LIKE '____-__-__';
