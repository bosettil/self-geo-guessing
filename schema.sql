-- Self Geo Guessing database (Supabase Postgres; also used for local tests with SQLite)
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tz TEXT NOT NULL,            -- creator's time zone; the day turns at midnight here
  join_code TEXT NOT NULL UNIQUE,
  start_date TEXT NOT NULL,    -- YYYY-MM-DD in tz, when the session started
  created_at DOUBLE PRECISION NOT NULL,
  players INTEGER NOT NULL DEFAULT 4  -- how many people the session is for
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id),
  name TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,  -- secret kept on the phone, no accounts
  color INTEGER NOT NULL,
  joined_date TEXT NOT NULL,   -- YYYY-MM-DD in the group's tz
  created_at DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS members_group ON members(group_id);

-- The answers. Never sent to a player before their own guess is saved.
CREATE TABLE IF NOT EXISTS rounds (
  group_id TEXT NOT NULL,
  date TEXT NOT NULL,          -- challenge key: 0001, 0002, …
  idx INTEGER NOT NULL,        -- 0..4
  image_id TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  place TEXT NOT NULL,
  country TEXT NOT NULL,
  PRIMARY KEY (group_id, date, idx)
);

CREATE TABLE IF NOT EXISTS guesses (
  member_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  date TEXT NOT NULL,
  idx INTEGER NOT NULL,
  started_at DOUBLE PRECISION NOT NULL, -- ms, set by the server when the round is first shown
  guessed_at DOUBLE PRECISION,          -- null while the round is open
  lat DOUBLE PRECISION,                    -- null: no pin placed
  lng DOUBLE PRECISION,
  distance_km DOUBLE PRECISION,
  points INTEGER,
  seconds DOUBLE PRECISION,
  PRIMARY KEY (member_id, date, idx)
);
CREATE INDEX IF NOT EXISTS guesses_day ON guesses(group_id, date);

-- Challenges whose results are open to the whole group (everyone required has finished).
CREATE TABLE IF NOT EXISTS days (
  group_id TEXT NOT NULL,
  date TEXT NOT NULL,
  revealed_at DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (group_id, date)
);


-- How many Street View viewers and maps the game has loaded from Google each month, so it can pause
-- itself before the free allowance runs out. kind: 'pano' or 'map'.
CREATE TABLE IF NOT EXISTS google_loads (
  month TEXT NOT NULL,         -- YYYY-MM, Pacific time like Google's billing
  kind TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (month, kind)
);
