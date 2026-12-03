CREATE TABLE click_resets (
  player_id TEXT NOT NULL REFERENCES players(id),
  id TEXT NOT NULL,
  day_index INTEGER NOT NULL,
  burpees INTEGER NOT NULL CHECK (burpees > 0),
  PRIMARY KEY (player_id, id)
);
--> statement-breakpoint
CREATE INDEX click_resets_by_day ON click_resets (player_id, day_index);
--> statement-breakpoint
CREATE TRIGGER apply_click_reset AFTER INSERT ON click_resets
BEGIN
  UPDATE players SET day_clicks = 0 WHERE id = NEW.player_id;
END;
