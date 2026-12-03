import { createChat } from './chat.js';
import { createReef } from './reef.js';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('ru-RU');
const titles = [
  { from: 0, icon: '🫧', name: 'Пук в аквариуме' },
  { from: 1, icon: '🐟', name: 'Шлёп по поплавку' },
  { from: 5, icon: '💦', name: 'Жопой на волне' },
  { from: 15, icon: '🪸', name: 'Завхоз мокрых дел' },
  { from: 35, icon: '🦀', name: 'Капитан «Хер утонешь»' },
  { from: 60, icon: '⚓', name: 'Адмирал голой кормы' },
  { from: 100, icon: '👑', name: 'Охуеть, я Посейдон' },
  { from: 200, icon: '🏆', name: 'Министр мокрых трусов' },
];

const titleFor = (dolphins) => titles.findLast(({ from }) => dolphins >= from);
const colorNames = { red: 'Красное', black: 'Чёрное', zero: 'Зеро' };
const moveNames = { rock: 'камень', scissors: 'ножницы', paper: 'бумага' };
const authForm = $('entry-form');
const nameInput = $('name');
const pinInput = $('pin');
const dialog = $('password-dialog');
let state;
let team;
let pending = 0;
let batch;
let sending = false;
let timer;
let polling = false;
let pollAgain = false;
let leaving = false;
let lastClick = -Infinity;
let skew = 0;
let authVersion = 0;
let stateVersion = 0;
let spinning = false;
let wager;
let resetting = false;
let resetId;
let wheelTurn = 0;
let dueling = false;
let duelTargets = '';
const chat = createChat({ request, batchId });
const reef = createReef({ request, onBest: refresh, onSessionExpired: showGuest });

async function request(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  };
  const response = await fetch('/api/' + path, options);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function feedback(id, message) {
  const element = $(id);
  element.textContent = message;
  element.hidden = !message;
}

function promptPin(active) {
  $('pin-field').hidden = !active;
  $('change-name').hidden = !active;
  pinInput.required = active;
  nameInput.readOnly = active;
  $('entry-title').textContent = active ? 'С возвращением!' : 'Вход в игру';
  $('entry-description').textContent = active
    ? 'Введи пароль, который получил при первом входе.'
    : 'Введи своё имя на русском. При первом входе мы выдадим пароль из 6 цифр.';
  $('enter').textContent = active ? 'Войти' : 'Продолжить';
  if (!active) pinInput.value = '';
}

const leaderboardMetrics = [
  { key: 'dolphins', label: 'Дельфины', short: 'Дельф.', icon: '🐬' },
  { key: 'burpees', label: 'Берпи', icon: '💪' },
  { key: 'flicks', label: 'Щелбаны', short: 'Щелб.', icon: '🤏' },
  { key: 'reefBest', label: 'Риф', icon: '🏆' },
];
let leaderboardSnapshot;

function renderLeaderboard(leaderboard) {
  const snapshot = JSON.stringify([Boolean(state), leaderboard]);
  if (snapshot === leaderboardSnapshot) return;
  leaderboardSnapshot = snapshot;
  $('player-count').textContent = number.format(leaderboard.length);
  $('player-count').hidden = false;
  $('board-empty').textContent = 'Пока нет игроков.';
  $('board-empty').hidden = leaderboard.length > 0;
  $('leaderboard').hidden = leaderboard.length === 0;
  const rows = leaderboard.map((player) => {
    const { name, dolphins, rank, self } = player;
    const row = document.createElement('li');
    const ownRow = Boolean(state && self);
    row.classList.toggle('self', ownRow);
    const place = document.createElement('span');
    place.className = 'place';
    place.textContent = number.format(rank);
    const identity = document.createElement('div');
    identity.className = 'player-name';
    identity.textContent = name + (ownRow ? ' (ты)' : '');
    const title = document.createElement('small');
    title.className = 'leader-title';
    title.textContent = titleFor(dolphins).name;
    identity.append(title);

    const totals = document.createElement('dl');
    totals.className = 'player-totals';
    for (const { key, label, short, icon } of leaderboardMetrics) {
      const entry = document.createElement('div');
      entry.className = 'player-metric';
      entry.dataset.stat = key;
      const term = document.createElement('dt');
      if (short) {
        const full = document.createElement('span');
        full.className = 'metric-full';
        full.textContent = label;
        const abbreviation = document.createElement('span');
        abbreviation.className = 'metric-short';
        abbreviation.setAttribute('aria-hidden', 'true');
        abbreviation.textContent = short;
        term.append(full, abbreviation);
      } else {
        term.textContent = label;
      }
      if (key === 'reefBest') term.title = 'Лучший счёт в Дельфиньем рифе';
      const value = document.createElement('dd');
      const symbol = document.createElement('span');
      symbol.className = 'metric-icon';
      symbol.setAttribute('aria-hidden', 'true');
      symbol.textContent = icon;
      const amount = document.createElement('strong');
      amount.textContent = number.format(player[key]);
      value.append(symbol, amount);
      entry.append(term, value);
      totals.append(entry);
    }
    row.append(place, identity, totals);
    return row;
  });
  $('leaderboard').replaceChildren(...rows);
}

function renderTeam() {
  if (!team) return;
  $('team-total').textContent = number.format(team.total);
  renderLeaderboard(team.leaderboard);
  const { history, colors } = team.roulette;
  const options = $('roulette-options');
  if (!options.childElementCount) {
    options.replaceChildren(...colors.map(({ color, multiplier, chance }, index) => {
      const label = document.createElement('label');
      label.className = 'roulette-choice';
      label.dataset.color = color;
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'roulette-color';
      input.value = color;
      input.checked = index === 0;
      const caption = document.createElement('span');
      caption.textContent = colorNames[color];
      const odds = document.createElement('small');
      odds.textContent = `×${multiplier} · ${chance}%`;
      caption.append(odds);
      label.append(input, caption);
      return label;
    }));
  }
  $('roulette-empty').hidden = history.length > 0;
  $('roulette-history').hidden = history.length === 0;
  $('roulette-history').replaceChildren(...history.map((round) => {
    const row = document.createElement('li');
    const actor = document.createElement('strong');
    actor.className = 'player-name';
    actor.textContent = round.name;
    const details = document.createElement('small');
    details.className = 'round-detail';
    details.textContent = `Ставка ${number.format(round.bet)} 🐬 на ${colorNames[round.color].toLowerCase()} · выпало ${colorNames[round.landed].toLowerCase()}`;
    actor.append(details);
    const delta = document.createElement('strong');
    delta.className = round.payout ? 'round-delta' : 'round-delta loss';
    delta.textContent = `${round.payout ? '+' : '−'}${number.format(Math.abs(round.payout - round.bet))} 🐬`;
    row.append(actor, delta);
    return row;
  }));
}

function showClock() {
  if (!state) return;
  const seconds = Math.max(0, Math.ceil((state.resetsAt - Date.now() - skew) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  $('reset-time').textContent = seconds >= 60
    ? `Пополнение через ${hours ? hours + ' ч ' : ''}${minutes} мин`
    : `Пополнение через ${seconds} сек`;
  if (!seconds) void refresh();
}

function render() {
  const signedIn = Boolean(state);
  document.body.classList.toggle('guest', !signedIn);
  for (const id of ['account', 'daily', 'status']) $(id).hidden = !signedIn;
  for (const id of ['entry', 'guest-label']) $(id).hidden = signedIn;
  renderRoulette();
  renderClickReset();
  renderDuel();
  if (!state) {
    $('my-total').textContent = '—';
    $('click-progress').textContent = '0 / 20';
    $('click-meter').value = 0;
    $('arena-message').textContent = 'Войди, чтобы начать собирать';
    return;
  }
  const queued = pending + (batch?.count ?? 0);
  const left = Math.max(0, state.remaining - queued);
  const confirmed = state.player.dolphins;
  const progress = Math.min(state.player.clicks % state.clicksPerDolphin + queued, state.clicksPerDolphin);
  $('my-total').textContent = number.format(confirmed);
  const title = titleFor(confirmed);
  const next = titles.find(({ from }) => from > confirmed);
  $('status-icon').textContent = title.icon;
  $('status-name').textContent = title.name;
  $('status-next').textContent = next ? `Следующее звание с ${next.from} 🐬` : 'Высшее звание';
  $('click-progress').textContent = `${progress} / ${state.clicksPerDolphin}`;
  $('click-meter').max = state.clicksPerDolphin;
  $('click-meter').value = progress;
  $('daily-left').textContent = number.format(left);
  $('daily-max').textContent = ' / ' + number.format(state.dailyClicks);
  $('daily-meter').max = state.dailyClicks;
  $('daily-meter').value = left;
  $('arena-message').textContent = state.remaining === 0
    ? 'Запас кликов на сегодня исчерпан'
    : left === 0 ? 'Сохраняем последние клики…' : 'Нажимай на дельфина';
  $('dolphin').setAttribute('aria-disabled', String(state.remaining === 0 || leaving || spinning || resetting || dueling));
  showClock();
}

function applyState(data) {
  stateVersion++;
  team = data;
  if (data.player) {
    state = data;
    chat.setPlayer(data.player.name);
    reef.setPlayer(data.player.name, data.player.reefBest);
    skew = data.serverNow - Date.now();
    $('account-name').textContent = data.player.name;
  } else if (state) {
    showGuest();
    return;
  }
  render();
  renderTeam();
}

function showGuest() {
  state = undefined;
  chat.setPlayer(null);
  reef.setPlayer(null);
  pending = 0;
  batch = undefined;
  wager = undefined;
  resetId = undefined;
  feedback('roulette-result', '');
  feedback('click-reset-result', '');
  feedback('duel-feedback', '');
  wheelTurn = 0;
  $('roulette-wheel').style.transform = '';
  clearTimeout(timer);
  promptPin(false);
  $('dolphin').removeAttribute('aria-disabled');
  render();
  renderTeam();
}

async function refresh() {
  if (sending || pending || batch || leaving || spinning || resetting || dueling || dialog.open || polling) return;
  polling = true;
  const version = authVersion;
  const revision = stateVersion;
  try {
    const data = await request('state');
    if (version === authVersion && revision === stateVersion && !sending && !pending && !batch && !leaving && !spinning && !resetting && !dueling) {
      applyState(data);
      feedback('game-feedback', '');
    }
  } catch (error) {
    if (version !== authVersion || revision !== stateVersion || spinning || resetting || dueling) return;
    if (!leaving) feedback('game-feedback', 'Не удалось обновить игру. Повторим автоматически.');
  } finally {
    polling = false;
    if (pollAgain) {
      pollAgain = false;
      void refresh();
    }
  }
}

function scheduleFlush(delay = 240) {
  clearTimeout(timer);
  timer = setTimeout(flush, delay);
}

function batchId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const values = crypto.getRandomValues(new Uint8Array(16));
  const hash = [...values].map(value => value.toString(16).padStart(2, '0')).join('');
  return hash.slice(0, 8) + '-' + hash.slice(8, 12) + '-' + hash.slice(12, 16) + '-' +
    hash.slice(16, 20) + '-' + hash.slice(20, 32);
}

async function flush() {
  if (sending || !state || (!pending && !batch)) return;
  if (!batch) {
    batch = { batch: batchId(), count: Math.min(pending, 20) };
    pending -= batch.count;
  }
  sending = true;
  let delay = 0;
  try {
    const data = await request('clicks', batch);
    const previous = Math.floor(state.player.clicks / state.clicksPerDolphin);
    batch = undefined;
    applyState(data);
    feedback('game-feedback', '');
    if (Math.floor(data.player.clicks / data.clicksPerDolphin) > previous) animate('+1 🐬');
  } catch (error) {
    if (error.status === 401) {
      showGuest();
      feedback('entry-feedback', 'Войди снова, чтобы продолжить.');
    } else {
      delay = 1500;
      feedback('game-feedback', 'Связь прервалась. Повторяем отправку кликов.');
    }
  } finally {
    sending = false;
    renderRoulette();
    renderClickReset();
    renderDuel();
    if (pending || batch) scheduleFlush(delay);
  }
}

function animate(label) {
  const item = $('click-indicator');
  item.textContent = label;
  item.classList.remove('pop');
  void item.offsetWidth;
  item.classList.add('pop');
}

function renderRoulette() {
  const minimum = team?.roulette.minimum ?? 5;
  const balance = state?.player.dolphins ?? 0;
  const locked = !state || balance < minimum;
  const controls = $('roulette-controls');
  controls.disabled = !wager && locked;
  const betInput = $('roulette-bet');
  betInput.disabled = Boolean(wager);
  betInput.max = balance;
  if (!wager && balance >= 1 && betInput.valueAsNumber > balance) betInput.value = balance;
  for (const input of $('roulette-options').querySelectorAll('input')) input.disabled = Boolean(wager);
  $('roulette-submit').disabled = spinning || resetting || dueling || leaving || sending || pending > 0 || Boolean(batch) || (!wager && locked);
  $('roulette-submit').textContent = spinning ? 'Крутим…' : wager ? 'Проверить ставку' : 'Крутить';
  $('roulette-hint').textContent = locked
    ? `Для вращения нужно от ${minimum} 🐬 на личном балансе.`
    : `На ставку доступно ${number.format(balance)} 🐬. Выплата включает ставку.`;
}

function renderClickReset() {
  if (!state) return;
  const { remaining, limit, cost } = state.clickResets;
  const full = state.remaining === state.dailyClicks;
  const button = $('click-reset');
  $('burpee-total').textContent = number.format(state.player.burpees);
  $('reset-stock').textContent = `Сбросов сегодня осталось ${remaining} из ${limit}${full && remaining ? ' · Запас полный' : ''}`;
  button.textContent = resetting ? 'Пополняем…' : resetId ? 'Проверить сброс' : `Сбросить запас за ${cost} берпи`;
  button.disabled = resetting || spinning || dueling || sending || leaving || pending > 0 || Boolean(batch) ||
    (!resetId && (remaining === 0 || full));
}

function duelResultText(duel) {
  return duel.result === 'won' ? `Ты выиграл дуэль с игроком ${duel.opponent} (${duel.wins}:${duel.losses}). Сопернику +1 щелбан.`
    : `Ты проиграл дуэль игроку ${duel.opponent} (${duel.wins}:${duel.losses}). Тебе +1 щелбан.`;
}

function renderDuel() {
  const duel = state?.duel;
  const pendingInvite = duel?.status === 'pending';
  const active = duel?.status === 'active';
  const waitingForMe = pendingInvite && duel.direction === 'incoming';
  const waitingForThem = pendingInvite && duel.direction === 'outgoing';
  const choices = $('duel-opponent');
  const targets = state?.leaderboard.filter(row => !row.self).map(row => row.name) ?? [];
  const key = JSON.stringify(targets);
  if (key !== duelTargets) {
    duelTargets = key;
    const previous = choices.value;
    choices.replaceChildren(new Option(targets.length ? 'Выбери игрока' : 'Пока нет соперников', ''),
      ...targets.map(name => new Option(name, name)));
    if (targets.includes(previous)) choices.value = previous;
  }
  const blocked = dueling || spinning || resetting || sending || pending > 0 || Boolean(batch) || leaving;
  $('duel-guest').hidden = Boolean(state);
  $('duel-profile').hidden = !state;
  $('duel-invite').hidden = !state || pendingInvite || active;
  $('duel-reply').hidden = !waitingForMe;
  $('duel-cancel').hidden = !waitingForThem;
  $('duel-moves').hidden = !active;
  $('duel-invite').querySelector('button').disabled = blocked || !choices.value;
  choices.disabled = blocked || !targets.length;
  for (const button of $('duel').querySelectorAll('[data-duel-action]')) {
    button.disabled = blocked || (button.dataset.duelAction === 'move' && duel?.played);
  }
  $('flick-total').textContent = number.format(state?.player.flicks ?? 0);

  let message = '';
  if (pendingInvite) message = waitingForMe ? `Вызов от игрока ${duel.opponent}.` : `Ждём ответа от игрока ${duel.opponent}.`;
  if (active) {
    const turn = duel.played ? 'Твой ход принят. Ждём соперника.'
      : duel.opponentPlayed ? 'Соперник уже выбрал. Твой ход.' : 'Твой ход.';
    message = `${duel.opponent} · ${duel.wins}:${duel.losses} · Раунд ${duel.round}. ${turn}`;
  }
  if (duel?.status === 'finished') message = duelResultText(duel);
  if (duel?.status === 'declined') message = duel.direction === 'incoming'
    ? 'Ты отклонил вызов.' : `Игрок ${duel.opponent} отклонил вызов.`;
  if (duel?.status === 'cancelled') message = 'Вызов отозван.';
  if (duel?.status === 'expired') message = 'Время дуэли вышло.';
  const status = $('duel-status');
  if (status.textContent !== message) feedback('duel-status', message);
  const round = duel?.lastRound;
  feedback('duel-round', round ? `Последний раунд: ты — ${moveNames[round.you]}, соперник — ${moveNames[round.opponent]}. ${
    { won: 'Ты выиграл', lost: 'Соперник выиграл', draw: 'Ничья' }[round.outcome]}.` : '');
  const last = state?.lastDuel;
  feedback('duel-last', last && last.id !== duel?.id ? `Прошлая дуэль. ${duelResultText(last)}` : '');
}

async function submitDuel(data) {
  if (!state || dueling || spinning || resetting || sending || pending || batch || leaving) return;
  dueling = true;
  feedback('duel-feedback', '');
  render();
  try {
    applyState(await request('duel', data));
  } catch (error) {
    if (error.status === 401) {
      showGuest();
      feedback('entry-feedback', 'Войди снова, чтобы продолжить.');
    } else {
      feedback('duel-feedback', error.status ? error.message : 'Связь прервалась. Обновляем дуэль.');
    }
  } finally {
    dueling = false;
    render();
    if (polling) pollAgain = true;
    else void refresh();
  }
}

$('duel-opponent').addEventListener('change', renderDuel);
$('duel-invite').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!$('duel-opponent').value) return;
  void submitDuel({ action: 'invite', opponent: $('duel-opponent').value, id: batchId() });
});
for (const button of $('duel').querySelectorAll('[data-duel-action]')) {
  button.addEventListener('click', () => {
    const duel = state?.duel;
    if (!duel) return;
    void submitDuel({ action: button.dataset.duelAction, id: duel.id, move: button.dataset.move, round: duel.round });
  });
}

$('click-reset').addEventListener('click', async () => {
  if (!state || $('click-reset').disabled) return;
  resetId ??= batchId();
  resetting = true;
  feedback('click-reset-result', '');
  render();
  const result = $('click-reset-result');
  try {
    const data = await request('clicks/reset', { id: resetId });
    resetId = undefined;
    applyState(data);
    result.dataset.tone = 'success';
    feedback('click-reset-result', `Запас пополнен. Лично тебе начислено +${data.chargedBurpees} берпи.`);
  } catch (error) {
    if (error.status === 401) {
      showGuest();
      feedback('entry-feedback', 'Войди снова, чтобы продолжить.');
    } else {
      if (error.status >= 400 && error.status < 500) resetId = undefined;
      result.dataset.tone = 'error';
      feedback('click-reset-result', resetId ? 'Ответ потерялся. Проверь сброс той же кнопкой.' : error.message);
    }
  } finally {
    resetting = false;
    render();
    void refresh();
  }
});

async function animateWheel(color) {
  const sectors = team.roulette.colors;
  let start = 0;
  for (const sector of sectors) {
    if (sector.color === color) break;
    start += sector.chance * 3.6;
  }
  const middle = start + sectors.find(sector => sector.color === color).chance * 1.8;
  const wheel = $('roulette-wheel');
  const target = wheelTurn + 1080 + (720 - middle - wheelTurn % 360) % 360;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    await wheel.animate([
      { transform: `rotate(${wheelTurn}deg)` }, { transform: `rotate(${target}deg)` },
    ], { duration: 950, easing: 'cubic-bezier(.15,.55,.16,1)' }).finished;
  }
  wheelTurn = target % 360;
  wheel.style.transform = `rotate(${wheelTurn}deg)`;
}

$('roulette-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state || $('roulette-submit').disabled) return;
  if (!wager) wager = {
    id: batchId(),
    color: new FormData(event.currentTarget).get('roulette-color'),
    bet: $('roulette-bet').valueAsNumber,
  };
  spinning = true;
  feedback('roulette-result', '');
  render();
  const result = $('roulette-result');
  try {
    const data = await request('spin', wager);
    // The animation presents the server's committed result.
    await animateWheel(data.round.landed);
    wager = undefined;
    applyState(data);
    const { landed, bet, payout } = data.round;
    result.dataset.tone = payout ? 'win' : 'loss';
    feedback('roulette-result', `Выпало ${colorNames[landed].toLowerCase()}. ${payout
      ? `Выигрыш +${number.format(payout - bet)} 🐬.` : `Проигрыш −${number.format(bet)} 🐬.`}`);
  } catch (error) {
    if (error.status === 401) {
      showGuest();
      feedback('entry-feedback', 'Войди снова, чтобы продолжить.');
    } else {
      if (error.status >= 400 && error.status < 500) wager = undefined;
      result.dataset.tone = 'error';
      feedback('roulette-result', error.status && !wager ? error.message : 'Ответ потерялся. Проверь ставку той же кнопкой.');
    }
  } finally {
    spinning = false;
    render();
    void refresh();
  }
});

$('dolphin').addEventListener('click', () => {
  if (!state) {
    nameInput.focus();
    return;
  }
  if (leaving || spinning || resetting || dueling || state.remaining <= pending + (batch?.count ?? 0)) return;
  const now = performance.now();
  if (now - lastClick < 200) return;
  lastClick = now;
  pending++;
  animate('+1 клик');
  render();
  if (!sending) scheduleFlush(160);
});

authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  feedback('entry-feedback', '');
  $('enter').disabled = true;
  try {
    const data = await request('enter', {
      name: nameInput.value, ...(!$('pin-field').hidden ? { pin: pinInput.value } : {}),
    });
    if (data.needsPin) {
      promptPin(true);
      pinInput.focus();
      return;
    }
    authVersion++;
    pinInput.value = '';
    if (data.pin !== undefined) {
      $('new-password').textContent = data.pin;
      dialog.showModal();
      $('copy-password').focus();
    } else if (polling) {
      pollAgain = true;
    } else {
      await refresh();
    }
  } catch (error) {
    feedback('entry-feedback', error.status ? error.message : 'Не удалось войти. Проверь связь и попробуй ещё раз.');
  } finally {
    $('enter').disabled = false;
  }
});

$('change-name').addEventListener('click', () => {
  promptPin(false);
  feedback('entry-feedback', '');
  nameInput.focus();
  nameInput.select();
});

dialog.addEventListener('cancel', (event) => event.preventDefault());
$('copy-password').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('new-password').textContent);
    feedback('copy-feedback', 'Пароль скопирован.');
  } catch {
    feedback('copy-feedback', 'Выдели и скопируй цифры вручную.');
  }
});
$('start-game').addEventListener('click', async () => {
  dialog.close();
  $('new-password').textContent = '';
  feedback('copy-feedback', '');
  if (polling) pollAgain = true;
  else await refresh();
  if (state) $('dolphin').focus();
});

$('logout').addEventListener('click', async () => {
  if (sending || pending || batch || spinning || resetting || dueling) {
    feedback('game-feedback', 'Ход ещё сохраняется. Нажми «Выйти» через пару секунд.');
    return;
  }
  leaving = true;
  authVersion++;
  $('logout').disabled = true;
  try {
    await request('logout', {});
    showGuest();
    feedback('game-feedback', '');
    nameInput.focus();
  } catch {
    feedback('game-feedback', 'Выйти не удалось. Попробуй ещё раз.');
  } finally {
    leaving = false;
    $('logout').disabled = false;
    renderRoulette();
    renderClickReset();
    renderDuel();
  }
});

setInterval(() => { if (!document.hidden) void refresh(); }, 6000);
setInterval(() => {
  if (!document.hidden && ['pending', 'active'].includes(state?.duel?.status)) void refresh();
}, 2000);
setInterval(showClock, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && pending && !sending) void flush();
  if (!document.hidden) {
    void refresh();
    void chat.refresh();
  }
});
void refresh();
