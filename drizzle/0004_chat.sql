CREATE TABLE chat_messages (
  sequence INTEGER PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id),
  id TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 300),
  created_ms INTEGER NOT NULL,
  UNIQUE (player_id, id)
);
--> statement-breakpoint
CREATE INDEX chat_by_player_time ON chat_messages (player_id, created_ms);
