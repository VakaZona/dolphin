import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canPlayReef, newReef, playReef, readReefSave, slideReef } from '../public/reef-game.js';

const firstFree = () => 0;
const blank = () => Array(20).fill(0);

test('the board has only empty squares and twos; only valid moves add a tile', () => {
  const start = newReef(firstFree);
  assert.equal(start.length, 20);
  assert.equal(start.filter(value => value === 2).length, 2);
  assert.equal(start.filter(value => value === 0).length, 18);
  assert.strictEqual(playReef(start, 'up', firstFree).board, start);
  const moved = playReef(start, 'left', firstFree);
  assert.deepEqual(moved.board.slice(0, 4), [4, 2, 0, 0]);
  assert.equal(moved.points, 4);
  assert.deepEqual(start.slice(0, 4), [2, 2, 0, 0]);
});

test('each tile merges once and all merged values are added to the score', () => {
  const board = blank();
  board.splice(0, 4, 2, 2, 4, 4);
  board.splice(8, 4, 2, 0, 0, 2);
  const left = slideReef(board, 'left');
  const right = slideReef(board, 'right');
  assert.deepEqual(left.board.slice(0, 4), [4, 8, 0, 0]);
  assert.deepEqual(right.board.slice(0, 4), [0, 0, 4, 8]);
  assert.deepEqual(left.board.slice(8, 12), [4, 0, 0, 0]);
  assert.equal(left.points, 16);

  const column = blank();
  for (const index of [1, 5, 13, 17]) column[index] = 2;
  const upwards = slideReef(column, 'up');
  assert.deepEqual([1, 5, 9, 13, 17].map(index => upwards.board[index]), [4, 4, 0, 0, 0]);
  const downwards = slideReef(column, 'down');
  assert.deepEqual([1, 5, 9, 13, 17].map(index => downwards.board[index]), [0, 0, 0, 4, 4]);
  assert.equal(downwards.points, 8);
});

test('motion records the source of each moving tile and shared merge destinations', () => {
  const board = blank();
  board.splice(0, 4, 0, 2, 2, 4);
  const left = slideReef(board, 'left', true);
  assert.deepEqual(left.board.slice(0, 4), [4, 4, 0, 0]);
  assert.deepEqual(left.slides, [{ from: 1, to: 0 }, { from: 2, to: 0 }, { from: 3, to: 1 }]);
  assert.deepEqual(left.merges, [0]);
  const right = slideReef(board, 'right', true);
  assert.deepEqual(right.slides, [{ from: 1, to: 2 }]);
  assert.deepEqual(right.merges, [2]);
  assert.equal(slideReef(left.board, 'up').slides, undefined);
});

test('blocked boards end the round, higher tiles still merge and old saves migrate', () => {
  const full = Array.from({ length: 20 }, (_, i) => (Math.floor(i / 4) + i % 4) % 2 ? 4 : 2);
  assert.equal(canPlayReef(full), false);
  const pair = blank();
  pair[0] = pair[1] = 2048;
  const { board, points: score } = slideReef(pair, 'left');
  assert.equal(board[0], 4096);
  assert.equal(score, 4096);
  assert.deepEqual(readReefSave(JSON.stringify({ board, score, best: score })), { board, score, best: score });
  assert.equal(readReefSave(JSON.stringify({ board, score, best: 1 })), null);
  assert.equal(readReefSave('{broken'), null);

  const legacy = blank();
  legacy[0] = 3;
  legacy[1] = 1;
  legacy[9] = -1;
  const migrated = readReefSave(JSON.stringify({ board: legacy, best: 4 }));
  assert.deepEqual(migrated.board.slice(0, 4), [8, 2, 0, 0]);
  assert.equal(migrated.board[9], 0);
  assert.equal(migrated.score, 16);
  assert.equal(migrated.best, 16);
});
