const timeFormat = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});

export function createChat({ request, batchId }) {
  const panel = document.getElementById('chat');
  const empty = document.getElementById('chat-empty');
  const list = document.getElementById('chat-messages');
  const form = document.getElementById('chat-form');
  const input = document.getElementById('chat-text');
  const button = document.getElementById('chat-send');
  const feedback = document.getElementById('chat-feedback');
  let player = null;
  let generation = 0;
  let cursor = 0;
  let reading = false;
  let readAgain = false;
  let sending = false;
  let retry;
  let scrollNext = false;

  function showFeedback(message) {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function append(messages) {
    if (!messages.length) return;
    const scroll = scrollNext || list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    for (const { sequence, name, text, createdAt } of messages) {
      const row = document.createElement('li');
      row.className = 'chat-message';
      row.classList.toggle('own-message', name === player);
      const header = document.createElement('div');
      const author = document.createElement('strong');
      author.className = 'chat-name';
      author.textContent = name;
      const time = document.createElement('time');
      time.dateTime = new Date(createdAt).toISOString();
      time.textContent = timeFormat.format(createdAt);
      header.append(author, time);
      const body = document.createElement('p');
      body.textContent = text;
      row.append(header, body);
      list.append(row);
      cursor = sequence;
    }
    while (list.childElementCount > 50) list.firstElementChild.remove();
    list.hidden = false;
    empty.hidden = true;
    if (scroll) list.scrollTop = list.scrollHeight;
    scrollNext = false;
  }

  async function refresh() {
    if (!player) return;
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    const version = generation;
    try {
      const { messages } = await request(`chat?after=${cursor}`);
      if (version !== generation) return;
      if (!messages.length && !cursor) empty.textContent = 'Пока сообщений нет.';
      append(messages);
    } catch {
      if (version === generation && !cursor) empty.textContent = 'Не удалось загрузить чат. Повторяем…';
    } finally {
      reading = false;
      if (readAgain) {
        readAgain = false;
        void refresh();
      }
    }
  }

  function setPlayer(name) {
    if (name === player) return;
    player = name;
    generation++;
    cursor = 0;
    retry = undefined;
    sending = false;
    scrollNext = false;
    list.replaceChildren();
    list.hidden = true;
    empty.hidden = false;
    empty.textContent = 'Загружаем чат…';
    input.value = '';
    button.disabled = false;
    showFeedback('');
    panel.hidden = !player;
    if (player) void refresh();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!player || sending || !text) return;
    const message = retry?.text === text ? retry : { id: batchId(), text };
    const version = generation;
    sending = true;
    button.disabled = true;
    showFeedback('');
    try {
      await request('chat', message);
      if (version !== generation) return;
      retry = undefined;
      if (input.value.trim() === text) input.value = '';
      scrollNext = true;
      void refresh();
    } catch (error) {
      if (version !== generation) return;
      retry = !error.status || error.status >= 500 ? message : undefined;
      showFeedback(retry ? 'Сообщение не удалось подтвердить. Попробуй отправить ещё раз.' : error.message);
    } finally {
      if (version === generation) {
        sending = false;
        button.disabled = false;
      }
    }
  });

  setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
  return { setPlayer, refresh };
}
