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
      { name: 'Борис', dolphins: 1, rank: 1 },
      { name: 'Анна', dolphins: 0, rank: 2 },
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
    } finally {
      DB.close();
    }
  }
});

test('a player can earn 20 dolphins per day from clicks and reach 100 in five days', async (t) => {
  const { send } = fixture(t);
  const { token } = await send('enter', { data: { name: 'Дарья' } });
  for (let d = 0; d < 5; d++) {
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
