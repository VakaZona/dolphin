import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { localDatabase } from '../src/local-db.mjs';
import { api } from '../src/game.mjs';

const origin = 'http://localhost:3000';
const start = 1_800_000_000_000;
const day = 86_400_000;

function fixture(t) {
  const DB = localDatabase(':memory:');
  t.after(() => DB.close());
  async function send(path, { data, token, time = start, ip = 'test', from = origin } = {}) {
    const headers = token ? { cookie: token } : {};
    if (data) Object.assign(headers, { 'content-type': 'application/json', origin: from });
    const request = new Request(origin + '/api/' + path, {
      method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined,
    });
    const response = await api(request, { DB }, time, ip);
    return {
      status: response.status, ...await response.json(),
      token: response.headers.get('set-cookie')?.split(';')[0],
    };
  }
  return { send, DB };
}

test('registration, cross-browser sign-in, session revocation and password throttling', async (t) => {
  const { send, DB } = fixture(t);
  const { roulette, ...empty } = await send('state');
  assert.deepEqual(empty, { status: 200, total: 0, leaderboard: [], token: undefined });
  assert.deepEqual(roulette.history, []);
  assert.equal((await send('enter', { data: { name: 'Alex' } })).status, 400);
  const [first, second] = await Promise.all([
    send('enter', { data: { name: '  Алёна Морская ' } }),
    send('enter', { data: { name: 'алёна морская' } }),
  ]);
  const registration = [first, second].find(result => result.pin);
  assert.equal([first, second].filter(result => result.needsPin).length, 1);
  assert.match(registration.pin, /^\d{6}$/);
  assert.notEqual(DB.prepare('SELECT pin_hash FROM players').first().pin_hash, registration.pin);
  assert.ok((await send('enter', { data: { name: 'АЛЁНА МОРСКАЯ' } })).needsPin);
  const wrong = registration.pin === '000000' ? '000001' : '000000';
  for (let count = 0; count < 7; count++) {
    assert.equal((await send('enter', { data: { name: 'Алёна Морская', pin: wrong } })).status, 401);
  }
  assert.equal((await send('enter', { data: { name: 'Алёна Морская', pin: registration.pin } })).status, 429);
  const time = start + 900_000;
  const login = await send('enter', { data: { name: 'Алёна Морская', pin: registration.pin }, time });
  assert.equal(login.status, 200);
  assert.equal(login.pin, undefined);
  assert.equal((await send('state', { token: login.token, time })).player.name.toLowerCase(), 'алёна морская');
  assert.equal((await send('logout', { data: {}, token: login.token, time })).status, 200);
  assert.equal((await send('state', { token: login.token, time })).player, undefined);
  assert.equal((await send('clicks', { data: {}, token: login.token, time })).status, 401);
});

test('idempotent credits, cross-origin rejection and a shared ranking', async (t) => {
  const { send } = fixture(t);
  const alice = await send('enter', { data: { name: 'Анна' } });
  const bob = await send('enter', { data: { name: 'Борис' } });
  const data = { batch: crypto.randomUUID(), count: 20 };
  const token = bob.token;
  assert.equal((await send('clicks', { data, token, from: 'https://other.invalid' })).status, 403);
  const both = await Promise.all([send('clicks', { data, token }), send('clicks', { data, token })]);
  assert.ok(both.every(result => result.player.clicks === 20));
  const spedUp = await send('clicks', { data: { ...data, batch: crypto.randomUUID() }, token });
  assert.equal(spedUp.accepted, 0);
  const state = await send('state', { token: alice.token });
  assert.equal(state.total, 1);
  assert.deepEqual(state.leaderboard.map(row => [row.name, row.dolphins, row.self]), [
    ['Борис', 1, false], ['Анна', 0, true],
  ]);
  const { roulette, ...guest } = await send('state');
  assert.deepEqual(roulette.history, []);
  assert.deepEqual(guest, {
    status: 200,
    total: 1,
    leaderboard: [
      { name: 'Борис', dolphins: 1, burpees: 0, flicks: 0, reefBest: 0, rank: 1 },
      { name: 'Анна', dolphins: 0, burpees: 0, flicks: 0, reefBest: 0, rank: 2 },
    ],
    token: undefined,
  });
  assert.equal((await send('clicks', { data: { ...data, batch: crypto.randomUUID() } })).status, 401);
});

test('roulette uses only the player’s balance and records exactly one settlement per bet', async (t) => {
  const { send, DB } = fixture(t);
  const { token } = await send('enter', { data: { name: 'Эдуард' } });
  await send('enter', { data: { name: 'Надежда' } });
  DB.prepare('UPDATE players SET clicks = 160 WHERE name = ?').bind('Надежда').run();
  DB.prepare('UPDATE players SET clicks = 99 WHERE name = ?').bind('Эдуард').run();
  const bet = (color, stake) => ({ id: crypto.randomUUID(), color, bet: stake });
  assert.equal((await send('spin', { data: bet('red', 1) })).status, 401);
  assert.equal((await send('spin', { data: bet('red', 1), token })).status, 409);
  DB.prepare('UPDATE players SET clicks = 100 WHERE name = ?').bind('Эдуард').run();
  assert.equal((await send('spin', { data: bet('red', 6), token })).status, 409);
  assert.equal((await send('spin', { data: bet('blue', 1), token })).status, 400);
  assert.equal((await send('spin', { data: bet('zero', 1.5), token })).status, 400);
  assert.equal((await send('spin', { data: bet('red', 1), token, from: 'https://other.invalid' })).status, 403);

  let slot = 45;
  t.mock.method(crypto, 'getRandomValues', (array) => { array[0] = slot; return array; });
  const red = bet('red', 5);
  const both = await Promise.all([send('spin', { data: red, token }), send('spin', { data: red, token })]);
  for (const result of both) {
    assert.deepEqual(result.round, { color: 'red', landed: 'red', bet: 5, payout: 10 });
    assert.equal(result.player.dolphins, 10);
    assert.equal(result.total, 18);
  }
  assert.equal(both[0].roulette.history.length, 1);
  assert.equal((await send('spin', { data: { ...red, bet: 1 }, token })).status, 409);

  slot = 46;
  const black = await send('spin', { data: bet('black', 2), token });
  assert.equal(black.round.payout, 4);
  slot = 92;
  const zero = await send('spin', { data: bet('zero', 2), token });
  assert.equal(zero.round.payout, 20);
  assert.equal(zero.player.dolphins, 30);
  const lossBet = bet('black', 30);
  const [loss, competing] = await Promise.all([
    send('spin', { data: lossBet, token }),
    send('spin', { data: bet('red', 30), token }),
  ]);
  const settled = [loss, competing].find(result => result.status === 200);
  assert.equal([loss, competing].filter(result => result.status === 409).length, 1);
  assert.equal(settled.round.payout, 0);
  assert.equal(settled.player.dolphins, 0);
  assert.equal(settled.player.clicks, 100);
  assert.equal(settled.total, 8);
  const guest = await send('state');
  assert.equal(guest.leaderboard[0].name, 'Надежда');
  assert.equal(guest.roulette.history.length, 4);
  assert.deepEqual(guest.roulette.history[0], { name: 'Эдуард', ...settled.round });
});

test('existing SQLite accounts, sessions and clicks survive the roulette migration', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dolphin-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'game.sqlite');
  const old = new DatabaseSync(path);
  old.exec(readFileSync(new URL('../drizzle/0000_game.sql', import.meta.url), 'utf8'));
  old.exec(`
    PRAGMA user_version = 1;
    INSERT INTO players (id, name, name_key, salt, pin_hash, joined_ms, clicks)
    VALUES ('player', 'Миша', 'миша', 'salt', 'hash', 1000, 149);
    INSERT INTO sessions VALUES ('session', 'player', 2000);
  `);
  old.close();
  for (let i = 0; i < 2; i++) {
    const DB = localDatabase(path);
    try {
      assert.equal(DB.prepare('SELECT clicks / 20 + roulette_delta AS dolphins FROM players').first().dolphins, 7);
      assert.equal(DB.prepare('SELECT COUNT(*) AS count FROM sessions').first().count, 1);
      assert.equal(DB.prepare('SELECT COUNT(*) AS count FROM roulette_spins').first().count, 0);
      assert.equal(DB.prepare('SELECT COUNT(*) AS count FROM click_resets').first().count, 0);
      assert.equal(DB.prepare('SELECT COUNT(*) AS count FROM duels').first().count, 0);
      assert.equal(DB.prepare('SELECT COUNT(*) AS count FROM chat_messages').first().count, 0);
      assert.equal(DB.prepare('SELECT COUNT(*) AS count FROM reef_scores').first().count, 0);
    } finally {
      DB.close();
    }
  }
});

test('one click allowance earns 20 dolphins and the balance can exceed 100', async (t) => {
  const { send } = fixture(t);
  const { token } = await send('enter', { data: { name: 'Дарья' } });
  for (let d = 0; d < 6; d++) {
    const time = start + d * day;
    const morning = await send('state', { token, time });
    assert.equal(morning.remaining, 400);
    let result;
    for (let i = 0; i <= 20; i++) {
      result = await send('clicks', {
        data: { batch: crypto.randomUUID(), count: 20 }, token, time: time + i * 4000,
      });
    }
    assert.equal(result.total, (d + 1) * 20);
    assert.equal(result.remaining, 0);
    assert.equal(result.accepted, 0);
  }
});

test('three daily refills charge each player once per reset and show burpees alongside dolphin scores', async (t) => {
  const { send } = fixture(t);
  const { token } = await send('enter', { data: { name: 'Рита' } });
  const other = await send('enter', { data: { name: 'Игорь' } });
  const reset = (params = {}) => send('clicks/reset', { data: { id: crypto.randomUUID() }, token, ...params });
  const click = (time) => send('clicks', { data: { batch: crypto.randomUUID(), count: 20 }, token, time });
  assert.equal((await reset({ token: undefined })).status, 401);
  assert.equal((await reset()).status, 409);
  assert.equal((await send('state', { token })).player.burpees, 0);

  const firstClick = await send('clicks', { data: { batch: crypto.randomUUID(), count: 1 }, token });
  assert.equal(firstClick.player.clicks, 1);
  assert.equal(firstClick.player.dolphins, 0);
  assert.equal(firstClick.total, 0);

  for (let n = 0; n < 3; n++) {
    const time = start + (n + 1) * 4000;
    const before = await click(time);
    assert.equal(before.remaining, n === 0 ? 379 : 380);
    const data = { id: crypto.randomUUID() };
    const repeats = await Promise.all([reset({ data, time }), reset({ data, time })]);
    for (const result of repeats) {
      assert.equal(result.status, 200);
      assert.equal(result.chargedBurpees, 10);
      assert.equal(result.remaining, 400);
      assert.equal(result.player.burpees, (n + 1) * 10);
      assert.equal(result.clickResets.remaining, 2 - n);
      assert.equal(result.player.dolphins, before.player.dolphins);
      assert.equal(result.player.clicks, before.player.clicks);
      assert.equal(result.total, before.total);
    }
  }
  await click(start + 16_000);
  assert.equal((await reset({ time: start + 16_000 })).status, 409);
  const otherState = await send('state', { token: other.token, time: start + 16_000 });
  assert.equal(otherState.player.burpees, 0);
  assert.equal(otherState.clickResets.remaining, 3);
  assert.equal(otherState.leaderboard.find(row => row.name === 'Рита').burpees, 30);
  const guest = await send('state');
  assert.equal(guest.player, undefined);
  assert.equal(guest.clickResets, undefined);
  assert.equal(guest.total, 4);
  assert.deepEqual(guest.leaderboard, [
    { name: 'Рита', dolphins: 4, burpees: 30, flicks: 0, reefBest: 0, rank: 1 },
    { name: 'Игорь', dolphins: 0, burpees: 0, flicks: 0, reefBest: 0, rank: 2 },
  ]);
  const tomorrow = start + day;
  assert.equal((await reset({ time: tomorrow })).status, 409);
  await click(tomorrow);
  const renewed = await reset({ time: tomorrow });
  assert.equal(renewed.player.burpees, 40);
  assert.equal(renewed.clickResets.remaining, 2);
});

test('a duel requires acceptance, hides moves, and records one flick for the match loser', async (t) => {
  const { send } = fixture(t);
  const alice = (await send('enter', { data: { name: 'Алиса' } })).token;
  const bob = (await send('enter', { data: { name: 'Борис' } })).token;
  const kate = (await send('enter', { data: { name: 'Катя' } })).token;
  const id = crypto.randomUUID();
  const action = (token, kind, params = {}) => send('duel', { token, data: { id, action: kind, ...params } });
  const state = (token) => send('state', { token });
  assert.equal((await action(undefined, 'invite', { opponent: 'Борис' })).status, 401);
  assert.equal((await action(alice, 'invite', { opponent: 'Алиса' })).status, 400);
  const invite = await action(alice, 'invite', { opponent: 'Борис' });
  assert.equal(invite.duel.status, 'pending');
  assert.equal((await action(alice, 'invite', { opponent: 'Борис' })).duel.id, id);
  assert.equal((await state(bob)).duel.direction, 'incoming');
  assert.equal((await state(kate)).duel, null);
  assert.equal((await state()).duel, undefined);
  assert.equal((await action(alice, 'move', { move: 'rock', round: 1 })).status, 409);
  assert.equal((await action(alice, 'accept')).status, 409);
  assert.equal((await action(kate, 'accept')).status, 409);
  assert.equal((await action(bob, 'accept')).duel.status, 'active');
  assert.equal((await action(kate, 'move', { move: 'rock', round: 1 })).status, 409);

  const first = await action(alice, 'move', { move: 'rock', round: 1 });
  assert.equal(first.duel.played, true);
  const other = await state(bob);
  assert.equal(other.duel.opponentPlayed, true);
  assert.equal(other.duel.lastRound, null);
  assert.ok(!JSON.stringify(other.duel).includes('rock'));
  assert.equal((await action(alice, 'move', { move: 'paper', round: 1 })).status, 409);
  const draw = await action(bob, 'move', { move: 'rock', round: 1 });
  assert.equal(draw.duel.lastRound.outcome, 'draw');
  assert.equal(draw.duel.round, 2);
  assert.equal(draw.duel.wins + draw.duel.losses, 0);
  assert.equal((await action(bob, 'move', { move: 'paper', round: 1 })).status, 409);
  for (const [round, left, right] of [[2, 'paper', 'rock'], [3, 'rock', 'scissors']]) {
    const replies = await Promise.all([
      action(bob, 'move', { move: right, round }), action(alice, 'move', { move: left, round }),
    ]);
    assert.ok(replies.every(reply => reply.status === 200));
  }
  const winner = await state(alice);
  const loser = await state(bob);
  assert.equal(winner.duel.result, 'won');
  assert.equal(loser.duel.result, 'lost');
  assert.deepEqual(loser.duel.lastRound, { you: 'scissors', opponent: 'rock', outcome: 'lost' });
  assert.equal(loser.duel.losses, 2);
  assert.equal(winner.player.flicks, 0);
  assert.equal(loser.player.flicks, 1);
  assert.equal(loser.total, 0);
  assert.equal((await action(bob, 'move', { move: 'scissors', round: 3 })).status, 409);
  assert.equal((await state()).leaderboard.find(row => row.name === 'Борис').flicks, 1);
  assert.equal((await send('duel', { token: kate, data: { id: crypto.randomUUID(), action: 'invite', opponent: 'Борис' } })).status, 200);
  const next = await state(bob);
  assert.equal(next.duel.status, 'pending');
  assert.equal(next.lastDuel.result, 'lost');
});

test('duel limits stop concurrent invites and repeated challenges and let requests expire', async (t) => {
  const { send } = fixture(t);
  const alice = (await send('enter', { data: { name: 'Алиса' } })).token;
  const bob = (await send('enter', { data: { name: 'Борис' } })).token;
  const kate = (await send('enter', { data: { name: 'Катя' } })).token;
  const request = (token, data, time = start) => send('duel', { token, data, time });
  const invite = (token, opponent, time) => request(token, { id: crypto.randomUUID(), action: 'invite', opponent }, time);
  const first = await invite(alice, 'Борис');
  assert.equal(first.status, 200);
  assert.equal((await invite(kate, 'Борис')).status, 409);
  assert.equal((await invite(alice, 'Катя')).status, 409);
  assert.equal((await request(bob, { id: first.duel.id, action: 'decline' })).duel.status, 'declined');
  assert.equal((await invite(alice, 'Борис')).status, 409);
  const second = await invite(alice, 'Катя');
  assert.equal(second.status, 200);
  assert.equal((await request(alice, { id: second.duel.id, action: 'cancel' })).duel.status, 'cancelled');
  const third = await invite(alice, 'Борис', start + 60_000);
  assert.equal(third.status, 200);
  assert.equal((await send('state', { token: bob, time: start + 11 * 60_000 })).duel.status, 'expired');
  assert.equal((await request(bob, { id: third.duel.id, action: 'accept' }, start + 11 * 60_000)).status, 409);
  assert.equal((await invite(alice, 'Катя', start + 11 * 60_000)).status, 409);
  const later = await invite(alice, 'Катя', start + 60 * 60_000);
  assert.equal(later.status, 200);
  await request(kate, { id: later.duel.id, action: 'accept' }, start + 60 * 60_000);
  const expired = await send('state', { token: alice, time: start + 90 * 60_000 });
  assert.equal(expired.duel.status, 'expired');
  assert.equal(expired.player.flicks, 0);
});

test('chat messages are limited to signed-in players and incremental reads preserve order and text', async (t) => {
  const { send } = fixture(t);
  const alice = (await send('enter', { data: { name: 'Алиса' } })).token;
  const bob = (await send('enter', { data: { name: 'Борис' } })).token;
  const content = { id: crypto.randomUUID(), text: '  Привет! <b>Тапок</b> 🩴  ', name: 'Борис' };
  const write = (token, text, time = start, id = crypto.randomUUID()) => send('chat', { token, data: { id, text }, time });
  assert.equal((await send('chat')).status, 401);
  assert.equal((await write(undefined, 'Сообщение')).status, 401);
  assert.equal((await write(alice, '   ')).status, 400);
  assert.equal((await write(alice, 'я'.repeat(301))).status, 400);
  assert.equal((await send('chat', { token: alice, data: content, from: 'https://other.invalid' })).status, 403);
  const responses = await Promise.all([
    send('chat', { token: alice, data: content }), send('chat', { token: alice, data: content }),
  ]);
  assert.ok(responses.every(reply => reply.sent));
  assert.equal((await write(alice, 'Ещё', start + 2999)).status, 429);
  assert.equal((await write(alice, 'Подмена', start + 3000, content.id)).status, 409);
  const first = await send('chat', { token: bob });
  assert.equal(first.status, 200);
  assert.deepEqual(first.messages, [
    { sequence: 1, name: 'Алиса', text: 'Привет! <b>Тапок</b> 🩴', createdAt: start },
  ]);
  assert.equal((await write(bob, 'Привет, Алиса!')).status, 200);
  assert.equal((await write(alice, 'Второе сообщение', start + 3000)).status, 200);
  const next = await send('chat?after=1', { token: alice, time: start + 3000 });
  assert.deepEqual(next.messages.map(({ sequence, name }) => [sequence, name]), [[2, 'Борис'], [3, 'Алиса']]);
  assert.deepEqual((await send('chat?after=3', { token: alice })).messages, []);
  assert.equal((await send('chat?after=-1', { token: alice })).status, 400);

  for (let i = 2; i < 53; i++) {
    assert.equal((await write(alice, 'Сообщение ' + i, start + i * 3000)).status, 200);
  }
  const backlog = (await send('chat', { token: bob })).messages;
  assert.equal(backlog.length, 50);
  assert.equal(backlog[0].sequence, 5);
  assert.equal(backlog.at(-1).sequence, 54);
});

test('reef scores are calculated on the server and survive restarts of the round', async (t) => {
  const { send, DB } = fixture(t);
  const alice = (await send('enter', { data: { name: 'Алиса' } })).token;
  const bob = (await send('enter', { data: { name: 'Борис' } })).token;
  const act = (token, data) => send('reef', { token, data });
  assert.equal((await act(undefined, { action: 'open' })).status, 401);
  const opened = await act(alice, { action: 'open' });
  assert.equal(opened.round.score, 0);
  assert.equal(opened.round.board.filter(value => value === 2).length, 2);
  assert.equal((await act(alice, { action: 'open' })).round.revision, 0);

  const board = Array(20).fill(0);
  board[0] = board[1] = 2;
  DB.prepare('UPDATE reef_scores SET board = ?').bind(JSON.stringify(board)).run();
  const options = { action: 'move', direction: 'left', revision: 0, score: 90000, best: 90000 };
  const duplicate = await Promise.all([act(alice, options), act(alice, options)]);
  const [accepted] = duplicate.filter(result => result.status === 200);
  assert.equal(duplicate.filter(result => result.status === 409).length, 1);
  assert.equal(accepted.round.board[0], 4);
  assert.equal(accepted.round.score, 4);
  assert.equal(accepted.round.best, 4);
  assert.equal((await act(alice, { action: 'open' })).round.score, 4);
  assert.equal((await act(bob, { action: 'open' })).round.best, 0);

  const reset = await act(alice, { action: 'restart', revision: accepted.round.revision });
  assert.equal(reset.round.score, 0);
  assert.equal(reset.round.best, 4);
  const stats = await send('state', { token: alice });
  assert.equal(stats.player.reefBest, 4);
  assert.equal(stats.total, 0);
  assert.equal((await send('state')).leaderboard.find(row => row.name === 'Алиса').reefBest, 4);
});
