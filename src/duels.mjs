const INVITE_TIME = 10 * 60_000;
const PLAY_TIME = 30 * 60_000;
const PAIR_COOLDOWN = 60_000;
const INVITE_WINDOW = 60 * 60_000;
const INVITE_LIMIT = 3;
// Paper beats rock, scissors beat paper, rock beats scissors.
const DUEL_MOVES = ['rock', 'paper', 'scissors'];

export function duelQuery(db, playerId, now, finishedOnly = false) {
  const filter = finishedOnly ? "AND d.status = 'finished'" : '';
  const order = finishedOnly ? '' : "(d.status IN ('pending', 'active') AND d.deadline_ms > ?) DESC,";
  return db.prepare(`
    SELECT d.*, c.name AS challenger, o.name AS opponent
    FROM duels AS d JOIN players AS c ON c.id = d.challenger_id JOIN players AS o ON o.id = d.opponent_id
    WHERE (d.challenger_id = ? OR d.opponent_id = ?) ${filter}
    ORDER BY ${order} d.updated_ms DESC, d.rowid DESC
    LIMIT 1
  `).bind(playerId, playerId, ...(finishedOnly ? [] : [now]));
}

export function duelView(row, playerId, now) {
  if (!row) return null;
  const challenger = row.challenger_id === playerId;
  const live = row.status === 'pending' || row.status === 'active';
  const outcome = row.last_outcome === 'draw' ? 'draw'
    : ((row.last_outcome === 'challenger') === challenger ? 'won' : 'lost');
  return {
    id: row.id, direction: challenger ? 'outgoing' : 'incoming',
    opponent: challenger ? row.opponent : row.challenger,
    status: live && row.deadline_ms <= now ? 'expired' : row.status,
    round: row.round, played: (challenger ? row.challenger_move : row.opponent_move) !== null,
    opponentPlayed: (challenger ? row.opponent_move : row.challenger_move) !== null,
    wins: challenger ? row.challenger_wins : row.opponent_wins,
    losses: challenger ? row.opponent_wins : row.challenger_wins,
    result: row.winner_id ? (row.winner_id === playerId ? 'won' : 'lost') : null,
    lastRound: row.last_outcome ? {
      you: DUEL_MOVES[challenger ? row.last_challenger_move : row.last_opponent_move],
      opponent: DUEL_MOVES[challenger ? row.last_opponent_move : row.last_challenger_move],
      outcome,
    } : null,
  };
}

export async function playDuel(db, playerId, data, now) {
  const { action, id, opponent, move, round } = data;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return { status: 400, error: 'Некорректный запрос дуэли.' };

  if (action === 'invite') {
    if (typeof opponent !== 'string' || !opponent || opponent.length > 40) return { status: 400, error: 'Выбери соперника.' };
    const target = await db.prepare('SELECT id FROM players WHERE name = ?').bind(opponent).first();
    if (!target || target.id === playerId) return { status: 400, error: 'Выбери другого игрока.' };
    const [, existing] = await db.batch([
      db.prepare(`
        INSERT INTO duels (id, challenger_id, opponent_id, created_ms, updated_ms, deadline_ms)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM duels WHERE status IN ('pending', 'active') AND deadline_ms > ?
          AND (challenger_id IN (?, ?) OR opponent_id IN (?, ?))
        ) AND (
          SELECT count(*) FROM duels WHERE challenger_id = ? AND created_ms > ?
        ) < ? AND NOT EXISTS (
          SELECT 1 FROM duels WHERE created_ms > ? AND
          ((challenger_id = ? AND opponent_id = ?) OR (challenger_id = ? AND opponent_id = ?))
        )
        ON CONFLICT(id) DO NOTHING
      `).bind(id, playerId, target.id, now, now, now + INVITE_TIME, now,
        playerId, target.id, playerId, target.id, playerId, now - INVITE_WINDOW, INVITE_LIMIT,
        now - PAIR_COOLDOWN, playerId, target.id, target.id, playerId),
      db.prepare('SELECT id FROM duels WHERE id = ? AND challenger_id = ? AND opponent_id = ?').bind(id, playerId, target.id),
    ]);
    if (!existing.results.length) return { status: 409, error: 'Вызов пока недоступен. У одного из вас уже есть дуэль или сработал лимит вызовов.' };
    return {};
  }

  if (action === 'move') {
    const selected = DUEL_MOVES.indexOf(move);
    if (selected === -1 || !Number.isSafeInteger(round) || round < 1) return { status: 400, error: 'Выбери ход.' };
    const result = await db.prepare(`
      UPDATE duels SET
        challenger_move = CASE WHEN challenger_id = ? THEN ? ELSE challenger_move END,
        opponent_move = CASE WHEN opponent_id = ? THEN ? ELSE opponent_move END,
        updated_ms = ?
      WHERE id = ? AND status = 'active' AND deadline_ms > ? AND round = ?
        AND ((challenger_id = ? AND challenger_move IS NULL) OR (opponent_id = ? AND opponent_move IS NULL))
      RETURNING id
    `).bind(playerId, selected, playerId, selected, now, id, now, round, playerId, playerId).first();
    return result ? {} : { status: 409, error: 'Ход уже сделан или этот раунд закончился.' };
  }

  if (!['accept', 'decline', 'cancel'].includes(action)) return { status: 400, error: 'Неизвестное действие.' };
  const status = { accept: 'active', decline: 'declined', cancel: 'cancelled' }[action];
  const result = await db.prepare(`
    UPDATE duels SET status = ?, updated_ms = ?, deadline_ms = ?
    WHERE id = ? AND status = 'pending' AND deadline_ms > ?
      AND CASE WHEN ? = 'cancelled' THEN challenger_id ELSE opponent_id END = ?
    RETURNING id
  `).bind(status, now, action === 'accept' ? now + PLAY_TIME : now, id, now, status, playerId).first();
  return result ? {} : { status: 409, error: 'Этот вызов уже недоступен.' };
}
