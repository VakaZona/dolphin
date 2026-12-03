CREATE TABLE duels (
  id TEXT PRIMARY KEY NOT NULL,
  challenger_id TEXT NOT NULL REFERENCES players(id),
  opponent_id TEXT NOT NULL REFERENCES players(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'finished', 'declined', 'cancelled')),
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  deadline_ms INTEGER NOT NULL,
  round INTEGER NOT NULL DEFAULT 1,
  challenger_wins INTEGER NOT NULL DEFAULT 0,
  opponent_wins INTEGER NOT NULL DEFAULT 0,
  challenger_move INTEGER CHECK (challenger_move BETWEEN 0 AND 2),
  opponent_move INTEGER CHECK (opponent_move BETWEEN 0 AND 2),
  last_challenger_move INTEGER,
  last_opponent_move INTEGER,
  last_outcome TEXT CHECK (last_outcome IN ('challenger', 'opponent', 'draw')),
  winner_id TEXT REFERENCES players(id),
  CHECK (challenger_id <> opponent_id)
);
--> statement-breakpoint
CREATE INDEX duels_by_challenger ON duels (challenger_id, created_ms);
--> statement-breakpoint
CREATE INDEX duels_by_opponent ON duels (opponent_id, created_ms);
--> statement-breakpoint
CREATE TRIGGER settle_duel_round AFTER UPDATE OF challenger_move, opponent_move ON duels
WHEN NEW.status = 'active' AND NEW.challenger_move IS NOT NULL AND NEW.opponent_move IS NOT NULL
BEGIN
  UPDATE duels SET
    last_challenger_move = NEW.challenger_move,
    last_opponent_move = NEW.opponent_move,
    last_outcome = result.outcome,
    challenger_move = NULL,
    opponent_move = NULL,
    round = NEW.round + 1,
    challenger_wins = NEW.challenger_wins + (result.outcome = 'challenger'),
    opponent_wins = NEW.opponent_wins + (result.outcome = 'opponent'),
    status = CASE WHEN result.winner IS NULL THEN 'active' ELSE 'finished' END,
    winner_id = result.winner
  FROM (
    SELECT outcome, CASE
      WHEN outcome = 'challenger' AND NEW.challenger_wins = 1 THEN NEW.challenger_id
      WHEN outcome = 'opponent' AND NEW.opponent_wins = 1 THEN NEW.opponent_id
    END AS winner
    FROM (
      SELECT CASE (NEW.challenger_move - NEW.opponent_move + 3) % 3
        WHEN 1 THEN 'challenger' WHEN 2 THEN 'opponent' ELSE 'draw'
      END AS outcome
    )
  ) AS result
  WHERE duels.id = NEW.id;
END;
