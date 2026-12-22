-- How many Street View viewers and maps the game has loaded from Google each month, so it can pause
-- itself before the free allowance runs out. kind: 'pano' or 'map'.
CREATE TABLE IF NOT EXISTS google_loads (
  month TEXT NOT NULL,         -- YYYY-MM, Pacific time like Google's billing
  kind TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (month, kind)
);
ALTER TABLE google_loads ENABLE ROW LEVEL SECURITY;
