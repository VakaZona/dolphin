ALTER TABLE players ADD COLUMN roulette_delta INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE roulette_spins (
  player_id TEXT NOT NULL REFERENCES players(id),
  id TEXT NOT NULL,
  color TEXT NOT NULL CHECK (color IN ('red', 'black', 'zero')),
  landed TEXT NOT NULL CHECK (landed IN ('red', 'black', 'zero')),
  bet INTEGER NOT NULL CHECK (bet > 0),
  payout INTEGER NOT NULL CHECK (payout >= 0),
  PRIMARY KEY (player_id, id)
);
--> statement-breakpoint
CREATE TRIGGER settle_roulette AFTER INSERT ON roulette_spins
BEGIN
  UPDATE players SET roulette_delta = roulette_delta + NEW.payout - NEW.bet
  WHERE id = NEW.player_id;
END;
