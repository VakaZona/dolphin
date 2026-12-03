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
let wheelTurn = 0;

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

function renderTeam() {
  if (!team) return;
  const { total, leaderboard } = team;
  $('team-total').textContent = number.format(total);
  $('player-count').textContent = number.format(leaderboard.length);
  $('player-count').hidden = false;
  $('board-empty').textContent = 'Пока нет игроков.';
  $('board-empty').hidden = leaderboard.length > 0;
  $('leaderboard').hidden = leaderboard.length === 0;
  const rows = leaderboard.map(({ name, dolphins, rank, self }) => {
    const row = document.createElement('li');
    const ownRow = Boolean(state && self);
    row.classList.toggle('self', ownRow);
    const place = document.createElement('span');
    place.className = 'place';
    place.textContent = number.format(rank);
    const identity = document.createElement('span');
    identity.className = 'player-name';
    identity.textContent = name + (ownRow ? ' (ты)' : '');
    const title = document.createElement('small');
    title.className = 'leader-title';
    title.textContent = titleFor(dolphins).name;
    identity.append(title);
    const score = document.createElement('strong');
    score.className = 'player-score';
    score.textContent = number.format(dolphins) + ' 🐬';
    row.append(place, identity, score);
    return row;
  });
  $('leaderboard').replaceChildren(...rows);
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
  $('dolphin').setAttribute('aria-disabled', String(state.remaining === 0 || leaving || spinning));
  showClock();
}

function applyState(data) {
  stateVersion++;
  team = data;
  if (data.player) {
    state = data;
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
  pending = 0;
  batch = undefined;
  wager = undefined;
  feedback('roulette-result', '');
  wheelTurn = 0;
  $('roulette-wheel').style.transform = '';
  clearTimeout(timer);
  promptPin(false);
  $('dolphin').removeAttribute('aria-disabled');
  render();
  renderTeam();
}

async function refresh() {
  if (sending || pending || batch || leaving || spinning || dialog.open || polling) return;
  polling = true;
  const version = authVersion;
  const revision = stateVersion;
  try {
    const data = await request('state');
    if (version === authVersion && revision === stateVersion && !sending && !pending && !batch && !leaving && !spinning) {
      applyState(data);
      feedback('game-feedback', '');
    }
  } catch (error) {
    if (version !== authVersion || revision !== stateVersion || spinning) return;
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
  $('roulette-submit').disabled = spinning || leaving || sending || pending > 0 || Boolean(batch) || (!wager && locked);
  $('roulette-submit').textContent = spinning ? 'Крутим…' : wager ? 'Проверить ставку' : 'Крутить';
  $('roulette-hint').textContent = locked
    ? `Для вращения нужно от ${minimum} 🐬 на личном балансе.`
    : `На ставку доступно ${number.format(balance)} 🐬. Выплата включает ставку.`;
}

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
  if (leaving || spinning || state.remaining <= pending + (batch?.count ?? 0)) return;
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
  if (sending || pending || batch || spinning) {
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
  }
});

setInterval(() => { if (!document.hidden) void refresh(); }, 6000);
setInterval(showClock, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && pending && !sending) void flush();
  if (!document.hidden) void refresh();
});
void refresh();
