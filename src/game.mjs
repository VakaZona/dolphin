import { duelQuery, duelView, playDuel } from './duels.mjs';
import { playReefForPlayer } from './reef.mjs';

const DAY = 86_400_000;
const SESSION_AGE = 30 * DAY;
const CLICKS_PER_DOLPHIN = 20;
const DAILY_CLICKS = 400;
const DAILY_RESETS = 3;
const BURPEES_PER_RESET = 10;
const CLICK_INTERVAL = 200;
const BURST = 20;
const ROULETTE_MINIMUM = 5;
const CHAT_COOLDOWN = 3000;
const CHAT_PAGE_SIZE = 50;
const ROULETTE_COLORS = [
  { color: 'red', chance: 46, multiplier: 2 },
  { color: 'black', chance: 46, multiplier: 2 },
  { color: 'zero', chance: 8, multiplier: 10 },
];
const encoder = new TextEncoder();
const NAME = /^[А-ЯЁа-яё]+(?:[ -][А-ЯЁа-яё]+)*$/u;

const hex = (bytes) => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
const randomHex = (length) => hex(crypto.getRandomValues(new Uint8Array(length)));
const digest = async (value) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100_000,
  }, key, 256));
}

function equalHash(left, right) {
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function createPin() {
  const number = new Uint32Array(1);
  do crypto.getRandomValues(number); while (number[0] >= 4_294_000_000);
  return String(number[0] % 1_000_000).padStart(6, '0');
}

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

function cookie(token, request, age) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return { 'set-cookie': `dolphin_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}` };
}

async function body(request) {
  const text = await request.text();
  if (text.length > 2048) return {};
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function limited(db, scope, now, period, max) {
  const window = now - now % period;
  const row = await db.prepare(`
    INSERT INTO attempts(scope, window_ms, count) VALUES (?, ?, 1)
    ON CONFLICT(scope) DO UPDATE SET
      count = CASE WHEN window_ms = excluded.window_ms THEN min(count + 1, ?) ELSE 1 END,
      window_ms = excluded.window_ms
    RETURNING count
  `).bind(scope, window, max + 1).first();
  return row.count > max;
}

async function startSession(db, id, request, now, pin) {
  const token = randomHex(32);
  await db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await digest(token), id, now + SESSION_AGE).run();
  return json({ signedIn: true, ...(pin === undefined ? {} : { pin }) }, 200, cookie(token, request, SESSION_AGE / 1000));
}

async function enter(db, request, now, ip) {
  const { name, pin } = await body(request);
  const displayName = typeof name === 'string' ? name.normalize('NFC').trim().replace(/ +/g, ' ') : '';
  if (displayName.length < 2 || displayName.length > 40 || !NAME.test(displayName)) {
    return json({ error: 'Введите имя кириллицей, от 2 до 40 букв, пробелов и дефисов.' }, 400);
  }
  const key = displayName.toLowerCase();
  if (await limited(db, `entry:${ip}`, now, 900_000, 120)) {
    return json({ error: 'Слишком много попыток. Попробуйте через 15 минут.' }, 429);
  }
  const player = await db.prepare('SELECT id, salt, pin_hash FROM players WHERE name_key = ?').bind(key).first();
  if (player) {
    if (pin === undefined) return json({ needsPin: true });
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return json({ error: 'Введите все 6 цифр пароля.' }, 400);
    if (await limited(db, `pin:${player.id}`, now, 900_000, 7)) {
      return json({ error: 'Слишком много попыток. Попробуйте через 15 минут.' }, 429);
    }
    if (!equalHash(await hashPin(pin, player.salt), player.pin_hash)) {
      return json({ error: 'Неверный пароль. Проверьте цифры и попробуйте ещё раз.' }, 401);
    }
    await db.prepare('DELETE FROM attempts WHERE scope = ?').bind(`pin:${player.id}`).run();
    return startSession(db, player.id, request, now);
  }
  if (pin !== undefined) return json({ error: 'Имя не найдено. Проверьте написание.' }, 400);
  const id = crypto.randomUUID();
  const code = createPin();
  const salt = randomHex(16);
  const token = randomHex(32);
  const hash = await hashPin(code, salt);
  const tokenHash = await digest(token);
  const results = await db.batch([
    db.prepare(`
      INSERT INTO players (id, name, name_key, salt, pin_hash, joined_ms)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name_key) DO NOTHING
    `).bind(id, displayName, key, salt, hash, now),
    db.prepare(`
      INSERT INTO sessions SELECT ?, id, ? FROM players WHERE id = ?
    `).bind(tokenHash, now + SESSION_AGE, id),
  ]);
  if (!results[0].meta.changes) return json({ needsPin: true });
  return json({ signedIn: true, pin: code }, 200, cookie(token, request, SESSION_AGE / 1000));
}

async function gameState(db, id, now) {
  const statements = [
    db.prepare(`
      SELECT id, name, clicks, joined_ms, day_index, day_clicks,
        CAST(clicks / ? AS INTEGER) + roulette_delta AS dolphins,
        coalesce(r.best, 0) AS reef_best,
        (SELECT coalesce(sum(burpees), 0) FROM click_resets WHERE player_id = p.id) AS burpees,
        (SELECT count(*) FROM duels AS d WHERE d.status = 'finished' AND d.winner_id <> p.id
          AND (d.challenger_id = p.id OR d.opponent_id = p.id)) AS flicks
      FROM players AS p LEFT JOIN reef_scores AS r ON r.player_id = p.id
      ORDER BY dolphins DESC, clicks DESC, joined_ms ASC, id ASC
    `).bind(CLICKS_PER_DOLPHIN),
    db.prepare(`
      SELECT p.name, s.color, s.landed, s.bet, s.payout
      FROM roulette_spins AS s JOIN players AS p ON p.id = s.player_id
      ORDER BY s.rowid DESC LIMIT 20
    `),
  ];
  if (id) statements.push(duelQuery(db, id, now), duelQuery(db, id, now, true), db.prepare(`
    SELECT count(*) AS used FROM click_resets AS r JOIN players AS p ON p.id = r.player_id
    WHERE r.player_id = ? AND r.day_index = CAST(max(0, ? - p.joined_ms) / ? AS INTEGER)
  `).bind(id, now, DAY));
  const [{ results }, { results: history }, duel, finished, personal] = await db.batch(statements);
  const leaderboard = results.map((row, i) => ({
    name: row.name, dolphins: row.dolphins, burpees: row.burpees, flicks: row.flicks, reefBest: row.reef_best, rank: i + 1,
    ...(id ? { self: row.id === id } : {}),
  }));
  const team = {
    total: leaderboard.reduce((sum, row) => sum + row.dolphins, 0), leaderboard,
    roulette: { minimum: ROULETTE_MINIMUM, colors: ROULETTE_COLORS, history },
  };
  if (!id) return team;
  const player = results.find(row => row.id === id);
  const dayIndex = Math.max(0, Math.floor((now - player.joined_ms) / DAY));
  const { used } = personal.results[0];
  return {
    ...team,
    player: { name: player.name, clicks: player.clicks, dolphins: player.dolphins, burpees: player.burpees,
      flicks: player.flicks, reefBest: player.reef_best, rank: leaderboard.find(row => row.self).rank },
    duel: duelView(duel.results[0], id, now),
    lastDuel: duelView(finished.results[0], id, now),
    remaining: DAILY_CLICKS - (player.day_index === dayIndex ? player.day_clicks : 0),
    clickResets: { remaining: DAILY_RESETS - used, limit: DAILY_RESETS, cost: BURPEES_PER_RESET },
    resetsAt: player.joined_ms + (dayIndex + 1) * DAY,
    serverNow: now, clicksPerDolphin: CLICKS_PER_DOLPHIN, dailyClicks: DAILY_CLICKS,
  };
}

async function click(db, id, request, now) {
  const { batch, count } = await body(request);
  if (typeof batch !== 'string' || !/^[a-f0-9-]{36}$/.test(batch) ||
      !Number.isInteger(count) || count < 1 || count > BURST) {
    return json({ error: 'Некорректное количество нажатий.' }, 400);
  }
  // An insert and its trigger share one transaction. Duplicate batch IDs never run the trigger.
  const statements = [
    db.prepare(`
      WITH pacing AS (
        SELECT id, max(day_index, CAST(max(0, ? - joined_ms) / ? AS INTEGER)) AS current_day,
          day_index, day_clicks, max(click_clock, ? - ? * ?) AS base_clock
        FROM players WHERE id = ?
      ), credit AS (
        SELECT *, max(0, min(?, ? - CASE WHEN day_index = current_day THEN day_clicks ELSE 0 END,
          CAST((? - base_clock) / ? AS INTEGER))) AS accepted
        FROM pacing
      )
      INSERT INTO click_batches (player_id, id, accepted, day_index, click_clock)
      SELECT id, ?, accepted, current_day, base_clock + accepted * ? FROM credit WHERE true
      ON CONFLICT(player_id, id) DO NOTHING
    `).bind(now, DAY, now, BURST, CLICK_INTERVAL, id, count, DAILY_CLICKS, now, CLICK_INTERVAL, batch, CLICK_INTERVAL),
    db.prepare('SELECT accepted FROM click_batches WHERE player_id = ? AND id = ?').bind(id, batch),
  ];
  const [, result] = await db.batch(statements);
  return json({ accepted: result.results[0].accepted, ...await gameState(db, id, now) });
}

async function resetClicks(db, playerId, request, now) {
  const { id } = await body(request);
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) {
    return json({ error: 'Некорректный запрос на сброс кликов.' }, 400);
  }
  // The quota check, personal charge and refill share a single transaction.
  const [, result] = await db.batch([
    db.prepare(`
      INSERT INTO click_resets (player_id, id, day_index, burpees)
      SELECT p.id, ?, p.day_index, ? FROM players AS p
      WHERE p.id = ? AND p.day_index = CAST(max(0, ? - p.joined_ms) / ? AS INTEGER)
        AND p.day_clicks > 0
        AND (SELECT count(*) FROM click_resets WHERE player_id = p.id AND day_index = p.day_index) < ?
      ON CONFLICT(player_id, id) DO NOTHING
    `).bind(id, BURPEES_PER_RESET, playerId, now, DAY, DAILY_RESETS),
    db.prepare('SELECT burpees FROM click_resets WHERE player_id = ? AND id = ?').bind(playerId, id),
  ]);
  const receipt = result.results[0];
  const state = await gameState(db, playerId, now);
  if (!receipt) {
    const error = state.clickResets.remaining === 0
      ? 'Все сбросы на сегодня использованы.' : 'Запас кликов уже полный.';
    return json({ error }, 409);
  }
  return json({ chargedBurpees: receipt.burpees, ...state });
}

function rouletteResult() {
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value); while (value[0] >= 4_294_967_200);
  let slot = value[0] % 100;
  for (const { color, chance } of ROULETTE_COLORS) {
    if (slot < chance) return color;
    slot -= chance;
  }
}

async function spin(db, playerId, request, now) {
  const { id, color, bet } = await body(request);
  const choice = ROULETTE_COLORS.find(option => option.color === color);
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !choice ||
      !Number.isSafeInteger(bet) || bet < 1 || !Number.isSafeInteger(bet * choice.multiplier)) {
    return json({ error: 'Выбери цвет и укажи целую ставку от 1 дельфинчика.' }, 400);
  }
  const landed = rouletteResult();
  const payout = landed === color ? bet * choice.multiplier : 0;
  // Eligibility, settlement and the history entry commit together. Retrying an ID reuses its result.
  const [, result] = await db.batch([
    db.prepare(`
      INSERT INTO roulette_spins (player_id, id, color, landed, bet, payout)
      SELECT id, ?, ?, ?, ?, ? FROM players
      WHERE id = ? AND CAST(clicks / ? AS INTEGER) + roulette_delta >= ?
      ON CONFLICT(player_id, id) DO NOTHING
    `).bind(id, color, landed, bet, payout, playerId, CLICKS_PER_DOLPHIN, Math.max(bet, ROULETTE_MINIMUM)),
    db.prepare('SELECT color, landed, bet, payout FROM roulette_spins WHERE player_id = ? AND id = ?').bind(playerId, id),
  ]);
  const round = result.results[0];
  if (!round) return json({ error: 'Для вращения нужно от 5 дельфинчиков и достаточно средств на ставку.' }, 409);
  if (round.color !== color || round.bet !== bet) return json({ error: 'Эта ставка уже сыграна.' }, 409);
  return json({ round, ...await gameState(db, playerId, now) });
}

async function readChat(db, after) {
  const cursor = after === null ? 0 : Number(after);
  if (!Number.isSafeInteger(cursor) || cursor < 0) return json({ error: 'Некорректный запрос чата.' }, 400);
  const { results } = await db.prepare(`
    SELECT m.sequence, p.name, m.text, m.created_ms AS createdAt
    FROM chat_messages AS m JOIN players AS p ON p.id = m.player_id
    WHERE m.sequence > ? ORDER BY m.sequence DESC LIMIT ?
  `).bind(cursor, CHAT_PAGE_SIZE).all();
  return json({ messages: results.reverse() });
}

async function postChat(db, playerId, request, now) {
  const { id, text } = await body(request);
  const message = typeof text === 'string' ? text.trim() : '';
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !message || message.length > 300) {
    return json({ error: 'Напиши от 1 до 300 символов.' }, 400);
  }
  const [, prior] = await db.batch([
    db.prepare(`
      INSERT INTO chat_messages (player_id, id, text, created_ms)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM chat_messages WHERE player_id = ? AND created_ms > ?
      ) ON CONFLICT(player_id, id) DO NOTHING
    `).bind(playerId, id, message, now, playerId, now - CHAT_COOLDOWN),
    db.prepare('SELECT text FROM chat_messages WHERE player_id = ? AND id = ?').bind(playerId, id),
  ]);
  const saved = prior.results[0];
  if (!saved) return json({ error: 'Между сообщениями должно пройти 3 секунды.' }, 429);
  if (saved.text !== message) return json({ error: 'Этот запрос уже отправил другое сообщение.' }, 409);
  return json({ sent: true });
}

export async function api(request, env, now = Date.now(), ip = 'local') {
  const db = env.DB;
  const url = new URL(request.url);
  const { pathname } = url;
  if (request.method === 'POST' && (
    request.headers.get('origin') !== url.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  )) return json({ error: 'Недопустимый запрос.' }, 403);

  if (pathname === '/api/enter' && request.method === 'POST') return enter(db, request, now, ip);

  const token = request.headers.get('cookie')?.match(/(?:^|; *)dolphin_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  const hash = token && await digest(token);
  if (pathname === '/api/logout' && request.method === 'POST') {
    if (hash) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash).run();
    return json({ signedIn: false }, 200, cookie('', request, 0));
  }
  const session = hash && await db.prepare('SELECT player_id FROM sessions WHERE token_hash = ? AND expires_ms > ?')
    .bind(hash, now).first();
  if (pathname === '/api/state' && request.method === 'GET') return json(await gameState(db, session?.player_id, now));
  if (!session) return json({ error: 'Войдите, чтобы продолжить.' }, 401);
  if (pathname === '/api/reef' && request.method === 'POST') {
    const result = await playReefForPlayer(db, session.player_id, await body(request));
    return result.error ? json({ error: result.error }, result.status) : json(result);
  }
  if (pathname === '/api/chat' && request.method === 'GET') return readChat(db, url.searchParams.get('after'));
  if (pathname === '/api/chat' && request.method === 'POST') return postChat(db, session.player_id, request, now);
  if (pathname === '/api/clicks' && request.method === 'POST') return click(db, session.player_id, request, now);
  if (pathname === '/api/clicks/reset' && request.method === 'POST') return resetClicks(db, session.player_id, request, now);
  if (pathname === '/api/spin' && request.method === 'POST') return spin(db, session.player_id, request, now);
  if (pathname === '/api/duel' && request.method === 'POST') {
    const result = await playDuel(db, session.player_id, await body(request), now);
    if (result.error) return json({ error: result.error }, result.status);
    return json(await gameState(db, session.player_id, now));
  }
  return json({ error: 'Страница не найдена.' }, 404);
}
