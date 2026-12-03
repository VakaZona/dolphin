export const reefColors = ['mint', 'coral', 'pink', 'violet', 'sand', 'sky', 'slate', 'periwinkle', 'lime', 'peach', 'gold'];
export const REEF_COLUMNS = 4;
export const REEF_ROWS = 5;
export const REEF_DIRECTIONS = ['left', 'up', 'right', 'down'];
const TILE_COUNT = REEF_COLUMNS * REEF_ROWS;

function addReefTile(board, random) {
  const free = [];
  board.forEach((value, index) => { if (!value) free.push(index); });
  if (free.length) board[free[Math.floor(random() * free.length)]] = 2;
}

export function newReef(random = Math.random) {
  const board = Array(TILE_COUNT).fill(0);
  addReefTile(board, random);
  addReefTile(board, random);
  return board;
}

export function slideReef(board, direction, trace = false) {
  const motion = trace ? { slides: [], merges: [] } : undefined;
  if (!REEF_DIRECTIONS.includes(direction)) return { board, points: 0 };
  const horizontal = direction === 'left' || direction === 'right';
  const reverse = direction === 'right' || direction === 'down';
  const lines = horizontal ? REEF_ROWS : REEF_COLUMNS;
  const length = horizontal ? REEF_COLUMNS : REEF_ROWS;
  const next = Array(TILE_COUNT).fill(0);
  let points = 0;
  for (let line = 0; line < lines; line++) {
    const indices = Array.from({ length }, (_, step) => {
      const position = reverse ? length - 1 - step : step;
      return horizontal ? line * REEF_COLUMNS + position : position * REEF_COLUMNS + line;
    });
    let write = 0;
    let last = 0;
    for (const index of indices) {
      const value = board[index];
      if (!value) continue;
      let destination;
      if (value === last && Number.isSafeInteger(value * 2)) {
        destination = indices[write - 1];
        next[destination] = value * 2;
        motion?.merges.push(destination);
        points += value * 2;
        last = 0;
      } else {
        destination = indices[write++];
        next[destination] = value;
        last = value;
      }
      if (destination !== index) motion?.slides.push({ from: index, to: destination });
    }
  }
  return { board: next.some((value, index) => value !== board[index]) ? next : board, points, ...motion };
}

export function playReef(board, direction, random = Math.random) {
  const result = slideReef(board, direction);
  if (result.board !== board) addReefTile(result.board, random);
  return result;
}

export const canPlayReef = (board) => REEF_DIRECTIONS.some(direction => slideReef(board, direction).board !== board);

export function readReefSave(raw) {
  try {
    const saved = JSON.parse(raw);
    if (!saved || !Array.isArray(saved.board) || saved.board.length !== TILE_COUNT) return null;
    const { board, score, best } = saved;
    if (score === undefined) {
      // The old board used character levels and one coral tile. Each tile was built from twos.
      if (board[9] !== -1 || !board.every((level, index) => index === 9 ||
          Number.isInteger(level) && level >= 0 && level <= 11) || !board.some(level => level > 0)) return null;
      const migrated = board.map(level => level > 0 ? 2 ** level : 0);
      const points = board.reduce((sum, level) => level > 1 ? sum + 2 ** level * (level - 1) : sum, 0);
      return { board: migrated, score: points, best: points };
    }
    const validTile = (value) => value === 0 || (Number.isSafeInteger(value) && value >= 2 && 2 ** Math.floor(Math.log2(value)) === value);
    if (!board.every(validTile) || !board.some(value => value > 0) || !Number.isSafeInteger(score) || score < 0 ||
        !Number.isSafeInteger(best) || best < score) return null;
    return { board, score, best };
  } catch {
    return null;
  }
}
