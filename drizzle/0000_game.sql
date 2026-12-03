CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  joined_ms INTEGER NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  day_index INTEGER NOT NULL DEFAULT 0,
  day_clicks INTEGER NOT NULL DEFAULT 0,
  click_clock INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  player_id TEXT NOT NULL REFERENCES players(id),
  expires_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS attempts (
  scope TEXT PRIMARY KEY NOT NULL,
  window_ms INTEGER NOT NULL,
  count INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS click_batches (
  player_id TEXT NOT NULL REFERENCES players(id),
  id TEXT NOT NULL,
  accepted INTEGER NOT NULL,
  day_index INTEGER NOT NULL,
  click_clock INTEGER NOT NULL,
  PRIMARY KEY (player_id, id)
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS record_clicks AFTER INSERT ON click_batches
BEGIN
  UPDATE players SET
    clicks = clicks + NEW.accepted,
    day_clicks = CASE WHEN day_index = NEW.day_index THEN day_clicks ELSE 0 END + NEW.accepted,
    day_index = NEW.day_index,
    click_clock = NEW.click_clock
  WHERE id = NEW.player_id;
END;
