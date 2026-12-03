import { newReef, playReef, REEF_DIRECTIONS } from '../public/reef-game.js';

function getReefRound(db, playerId) {
  return db.prepare('SELECT board, score, best, revision FROM reef_scores WHERE player_id = ?').bind(playerId).first();
}

const reefRound = (row) => ({ ...row, board: JSON.parse(row.board) });

export async function playReefForPlayer(db, playerId, { action, revision, direction }) {
  if (action === 'open') {
    await db.prepare('INSERT INTO reef_scores (player_id, board) VALUES (?, ?) ON CONFLICT(player_id) DO NOTHING')
      .bind(playerId, JSON.stringify(newReef())).run();
    return { round: reefRound(await getReefRound(db, playerId)) };
  }
  if (!['move', 'restart'].includes(action) || !Number.isSafeInteger(revision) || revision < 0 ||
      (action === 'move' && !REEF_DIRECTIONS.includes(direction))) {
    return { error: 'Некорректный ход.', status: 400 };
  }
  const current = await getReefRound(db, playerId);
  if (!current || current.revision !== revision) {
    return { error: 'Партия изменилась. Загружаем текущий ход.', status: 409 };
  }
  const board = JSON.parse(current.board);
  const move = action === 'move' ? playReef(board, direction) : { board: newReef(), points: 0 };
  if (move.board === board) return { round: reefRound(current) };
  const score = action === 'restart' ? 0 : current.score + move.points;
  const best = Math.max(current.best, score);
  const updated = await db.prepare(`
    UPDATE reef_scores SET board = ?, score = ?, best = ?, revision = revision + 1
    WHERE player_id = ? AND revision = ?
    RETURNING board, score, best, revision
  `).bind(JSON.stringify(move.board), score, best, playerId, revision).first();
  return updated ? { round: reefRound(updated) } : { error: 'Партия изменилась. Загружаем текущий ход.', status: 409 };
}
