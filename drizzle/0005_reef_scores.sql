CREATE TABLE reef_scores (
  player_id TEXT PRIMARY KEY NOT NULL REFERENCES players(id),
  board TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0 CHECK (score >= 0),
  best INTEGER NOT NULL DEFAULT 0 CHECK (best >= score),
  revision INTEGER NOT NULL DEFAULT 0
);
