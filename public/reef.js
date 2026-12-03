import { reefColors, REEF_COLUMNS, newReef, playReef, slideReef, canPlayReef, readReefSave } from './reef-game.js';

const saveKey = 'dolphin-reef-v2';
const legacySaveKey = 'dolphin-reef-v1';
const keys = { ArrowLeft: 'left', ArrowUp: 'up', ArrowRight: 'right', ArrowDown: 'down' };
const number = new Intl.NumberFormat('ru-RU');
const plural = new Intl.PluralRules('ru-RU');
const pointsLabel = (value) => `${number.format(value)} ${{ one: 'очко', few: 'очка', many: 'очков', other: 'очка' }[plural.select(value)]}`;

export function createReef({ request, onBest, onSessionExpired }) {
  const dialog = document.getElementById('reef-dialog');
  const field = document.getElementById('reef-board');
  const progress = document.getElementById('reef-progress');
  const record = document.getElementById('reef-best');
  const stat = document.getElementById('reef-stat');
  const feedback = document.getElementById('reef-feedback');
  const retry = document.getElementById('reef-retry');
  const restart = document.getElementById('reef-restart');
  const moveButtons = dialog.querySelectorAll('[data-reef-move]');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let player = null;
  let accountBest = 0;
  let localRound;
  let accountRound;
  let generation = 0;
  let busy = false;
  let needsSync = false;
  let message = '';
  let gesture;

  function save() {
    try {
      localStorage.setItem(saveKey, JSON.stringify(localRound));
    } catch {
      // The game remains playable when browser storage is unavailable.
    }
  }

  function loadLocal() {
    if (localRound) return;
    let saved;
    try {
      saved = readReefSave(localStorage.getItem(saveKey)) ?? readReefSave(localStorage.getItem(legacySaveKey));
    } catch {
      saved = null;
    }
    localRound = saved ?? { board: newReef(), score: 0, best: 0 };
    save();
  }

  function renderStat() {
    const best = player ? accountBest : localRound?.best ?? 0;
    stat.textContent = `Лучший счёт: ${pointsLabel(best)}`;
  }

  function renderControls() {
    const round = player ? accountRound : localRound;
    const finished = round && !canPlayReef(round.board);
    feedback.textContent = message || (finished ? 'Ходов больше нет. Можно начать новую партию.' : '');
    feedback.hidden = !feedback.textContent;
    retry.hidden = !needsSync;
    retry.disabled = busy;
    restart.disabled = busy || needsSync || !round;
    for (const button of moveButtons) {
      button.disabled = needsSync || !round || finished;
      button.setAttribute('aria-disabled', String(busy || button.disabled));
    }
  }

  function render(plan) {
    const round = player ? accountRound : localRound;
    const board = round?.board ?? [];
    progress.textContent = `Счёт: ${pointsLabel(round?.score ?? 0)}`;
    record.textContent = `Рекорд: ${number.format(round?.best ?? accountBest)}`;
    field.replaceChildren(...board.map((value) => {
      const cell = document.createElement('span');
      cell.className = 'reef-cell';
      cell.setAttribute('aria-hidden', 'true');
      if (value) {
        const color = reefColors[Math.min(Math.log2(value), reefColors.length) - 1];
        const tile = document.createElement('span');
        tile.className = `reef-tile reef-${color}`;
        tile.textContent = value;
        cell.append(tile);
      }
      return cell;
    }));
    const rows = [];
    for (let i = 0; i < board.length; i += REEF_COLUMNS) {
      rows.push(`Ряд ${rows.length + 1}: ${board.slice(i, i + REEF_COLUMNS).map(value => value || 'пусто').join(', ')}`);
    }
    field.setAttribute('aria-label', rows.length ? `Игровое поле. ${rows.join('. ')}` : 'Игровое поле');
    renderControls();
    renderStat();
    if (plan && dialog.open && !reducedMotion.matches) animateArrival(board, plan);
  }

  async function animateSlide(plan) {
    if (reducedMotion.matches || !dialog.open) return;
    const cells = Array.from(field.children);
    if (cells.length !== plan.board.length) return;
    const bounds = cells.map(cell => cell.getBoundingClientRect());
    const moves = plan.slides.map(({ from, to }) => {
      const tile = cells[from].firstElementChild;
      if (!tile) return undefined;
      for (const animation of tile.getAnimations()) animation.finish();
      const x = bounds[to].left - bounds[from].left;
      const y = bounds[to].top - bounds[from].top;
      tile.classList.add('reef-sliding');
      return tile.animate([
        { transform: 'translate(0, 0)' }, { transform: `translate(${x}px, ${y}px)` },
      ], { duration: 135, easing: 'cubic-bezier(.2,.7,.25,1)', fill: 'forwards' }).finished;
    });
    await Promise.allSettled(moves);
  }

  function animateArrival(board, plan) {
    board.forEach((value, index) => {
      if (!value) return;
      const tile = field.children[index].firstElementChild;
      if (plan.merges.includes(index)) {
        tile.animate([
          { transform: 'scale(.94)' }, { transform: 'scale(1.11)', offset: .47 }, { transform: 'scale(1)' },
        ], { duration: 175, easing: 'ease-out' });
      } else if (!plan.board[index]) {
        tile.animate([
          { transform: 'scale(.66)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 },
        ], { duration: 165, easing: 'ease-out' });
      }
    });
  }

  async function remote(action, direction, plan) {
    if (!player || busy || (needsSync && action !== 'open')) return;
    const version = generation;
    busy = true;
    message = action === 'open' ? 'Загружаем партию…' : '';
    const animation = plan && animateSlide(plan);
    if (plan) renderControls();
    else render();
    let completed = false;
    try {
      const [{ round }] = await Promise.all([request('reef', { action, direction, revision: accountRound?.revision }), animation]);
      if (version !== generation) return;
      accountRound = round;
      completed = true;
      if (round.best > accountBest) {
        accountBest = round.best;
        onBest();
      }
      needsSync = false;
      message = '';
    } catch (error) {
      await animation;
      if (version !== generation) return;
      if (error.status === 401) {
        onSessionExpired();
        message = 'Сессия закончилась. Войди снова, чтобы продолжить партию аккаунта.';
        render();
        return;
      }
      needsSync = true;
      message = error.status === 409
        ? 'Партия изменилась в другой вкладке. Загрузи текущий ход.'
        : 'Не удалось связаться с сервером. Загрузи партию, чтобы продолжить.';
    } finally {
      if (version === generation) {
        busy = false;
        render(completed ? plan : undefined);
      }
    }
  }

  async function move(direction) {
    if (busy || needsSync) return;
    const board = player ? accountRound?.board : localRound.board;
    if (!board) return;
    const plan = slideReef(board, direction, true);
    if (plan.board === board) return;
    if (player) {
      void remote('move', direction, plan);
      return;
    }
    const version = generation;
    busy = true;
    renderControls();
    await animateSlide(plan);
    if (version !== generation) return;
    const result = playReef(board, direction);
    const score = localRound.score + result.points;
    localRound = { board: result.board, score, best: Math.max(localRound.best, score) };
    save();
    busy = false;
    render(plan);
  }

  function setPlayer(name, best = 0) {
    if (name === player) {
      accountBest = Math.max(accountBest, best);
      renderStat();
      return;
    }
    player = name;
    accountBest = best;
    accountRound = undefined;
    generation++;
    busy = false;
    needsSync = false;
    message = '';
    renderStat();
    if (!dialog.open) return;
    if (player) void remote('open');
    else {
      loadLocal();
      render();
    }
  }

  document.getElementById('reef-open').addEventListener('click', () => {
    message = '';
    if (!player) loadLocal();
    dialog.showModal();
    if (player) void remote('open');
    else render();
    field.focus({ preventScroll: true });
  });

  restart.addEventListener('click', () => {
    if (player) void remote('restart');
    else {
      localRound = { board: newReef(), score: 0, best: localRound.best };
      save();
      render();
    }
    field.focus({ preventScroll: true });
  });
  retry.addEventListener('click', () => { void remote('open'); });

  for (const button of moveButtons) button.addEventListener('click', () => move(button.dataset.reefMove));
  dialog.addEventListener('keydown', (event) => {
    const direction = keys[event.key];
    if (!direction) return;
    event.preventDefault();
    if (!event.repeat) move(direction);
  });

  field.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    field.setPointerCapture(event.pointerId);
  });
  field.addEventListener('pointerup', (event) => {
    if (gesture?.id !== event.pointerId) return;
    const x = event.clientX - gesture.x;
    const y = event.clientY - gesture.y;
    gesture = undefined;
    if (Math.max(Math.abs(x), Math.abs(y)) < 22) return;
    move(Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up'));
  });
  field.addEventListener('lostpointercapture', () => { gesture = undefined; });

  loadLocal();
  renderStat();
  return { setPlayer };
}
