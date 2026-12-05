/**
 * `window.parallelCode.ui`: cards a visualization can borrow from the app's
 * board, built inside its frame, and the stylesheet behind them and the
 * app-styled controls. A function expression as plain text, for the same
 * reason as the bridge it is part of: keep it free of backticks, `${`
 * and a closing script tag. The bridge calls it with:
 * - `openTask(taskId)` and `answerTask(taskId, { near })`: the page's own actions, Promises.
 * - `projects()`: the projects in the latest data.
 * It returns `ui`, the page's API; `style(css)`, which the bridge calls
 * with the stylesheet the app sends and again, with nothing, once the page is
 * written, so a page that only uses the classes gets them too; and `box(near)`,
 * which the bridge uses to say where the page drew a task.
 *
 * Built from `document.createElement` and `textContent` only, so a task name
 * is never read as markup.
 */
export const VIZ_UI_KIT = `({ openTask, answerTask, projects }) => {
  // The status words, also what the glyph says to a screen reader.
  const STATUS = {
    working: 'Working',
    'needs-you': 'Needs you',
    done: 'Done',
    failed: 'Failed',
    idle: 'Idle',
  };
  // What a task that waits on the user asks for, in the board card's words.
  const ASK = {
    'needs-you': ['Needs input', 'Answer'],
    failed: ['Failed', 'Show error'],
    done: ['Ready for review', 'Review'],
  };
  let css = '';
  let sheet = null;
  // First in the head: a rule of the page's own on the same class comes later and wins.
  const style = (text) => {
    if (typeof text === 'string') css = text;
    if (!document.head) return;
    if (!sheet || !sheet.isConnected) {
      sheet = document.createElement('style');
      document.head.prepend(sheet);
    }
    if (sheet.textContent !== css) sheet.textContent = css;
  };
  // As the app's sidebar says it: just now, 4m, 2h, 3d.
  const age = (since) => {
    const minutes = Math.floor(Math.max(0, Date.now() - since) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return minutes + 'm';
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? hours + 'h' : Math.floor(hours / 24) + 'd';
  };
  let clock = null;
  // One clock for every card, started by the first age shown, as the board's minute clock.
  const keepCounting = () => {
    if (clock) return;
    clock = setInterval(() => {
      for (const time of document.querySelectorAll('time.pc-card-age'))
        time.textContent = age(Number(time.dataset.since));
    }, 30000);
  };
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = String(text);
    return element;
  };
  const ageItem = (since) => {
    const time = node('time', 'pc-card-meta-text pc-card-age', age(since));
    time.dateTime = new Date(since).toISOString();
    time.dataset.since = String(since);
    time.title = 'Since ' + new Date(since).toLocaleString();
    keepCounting();
    return time;
  };
  const metaRow = (items) => {
    const row = node('div', 'pc-card-meta');
    for (const item of items) {
      const plain = typeof item !== 'object';
      const part = node('span', 'pc-card-meta-item');
      if (!plain && 'since' in item) {
        part.append(ageItem(Number(item.since)));
        row.append(part);
        continue;
      }
      part.append(node('span', 'pc-card-meta-text', plain ? item : item.text));
      if (!plain && item.color) {
        const bar = node('i', 'pc-card-color');
        bar.style.background = String(item.color);
        part.prepend(bar);
      }
      row.append(part);
    }
    return row;
  };
  const askRow = (label, action) => {
    const row = node('div', 'pc-card-ask');
    if (label) row.append(node('span', 'pc-card-label', label));
    if (action) {
      const button = node('button', 'pc-card-action', action.text);
      button.type = 'button';
      button.onclick = action.onClick;
      row.append(button);
    }
    return row;
  };
  const card = (options) => {
    style();
    const root = node('div', 'pc-card');
    const head = node(options.onClick ? 'button' : 'div', 'pc-card-title');
    if (options.onClick) {
      head.type = 'button';
      head.onclick = options.onClick;
    }
    // The name is cut after two lines; the tooltip keeps all of it.
    head.title = String(options.title);
    const glyph = node('span', 'pc-card-glyph');
    if (STATUS[options.status]) {
      root.dataset.status = options.status;
      glyph.setAttribute('role', 'img');
      glyph.setAttribute('aria-label', STATUS[options.status]);
    } else glyph.setAttribute('aria-hidden', 'true');
    head.append(glyph, node('span', 'pc-card-name', options.title));
    root.append(head);
    // A time the page has no number for says nothing, so it is left out.
    const meta = (options.meta || []).filter(
      (item) => item && !(typeof item === 'object' && 'since' in item && !Number.isFinite(item.since)),
    );
    if (meta.length) root.append(metaRow(meta));
    if (options.label || options.action) root.append(askRow(options.label, options.action));
    return root;
  };
  // Where something is in the window, from an element or the page's own numbers;
  // null for anything else, which leaves a popup where it would be without it.
  const box = (near) => {
    const element = Boolean(near) && typeof near.getBoundingClientRect === 'function';
    const rect = element ? near.getBoundingClientRect() : near;
    if (!rect) return null;
    // A hidden or detached element measures 0 × 0 at the origin: nowhere to be beside.
    if (element && rect.width === 0 && rect.height === 0) return null;
    const { left, top, width, height } = rect;
    const finite = [left, top, width, height].every(
      (value) => typeof value === 'number' && Number.isFinite(value),
    );
    return finite && width >= 0 && height >= 0 ? { left, top, width, height } : null;
  };
  // A fixed panel of the page's beside near: to its right where there is room,
  // else to its left, level with its top, inside the window. Keep in step with
  // placeBeside in src/viz/place.ts, which places the app's popups the same way.
  const place = (element, near) => {
    const at = box(near);
    if (!element || !at) return;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const right = at.left + at.width + 8;
    const left = right + width <= innerWidth - 12 ? right : at.left - 8 - width;
    const inside = (value, length, room) => Math.max(12, Math.min(value, room - length - 12));
    element.style.left = inside(left, width, innerWidth) + 'px';
    element.style.top = inside(at.top, height, innerHeight) + 'px';
    element.style.right = 'auto';
    element.style.bottom = 'auto';
  };
  // Said on the card that failed to act, since the page may not be listening.
  const report = (root, error) => {
    let line = root.querySelector('.pc-card-error');
    if (!line) {
      line = node('p', 'pc-card-error');
      line.setAttribute('role', 'alert');
      root.append(line);
    }
    line.textContent = error.message;
  };
  const taskCard = (task, options) => {
    const project = projects().find((candidate) => candidate.id === task.projectId);
    const agents = [...new Set((task.agents || []).map((agent) => agent.name))].join(', ');
    const ask = ASK[task.status];
    // The app's reason, such as Approve request, says more than the status does.
    const attention = task.attention || {};
    const open = () => openTask(task.id).catch((error) => report(root, error));
    // A waiting agent is answered over the page; anything else needs the task itself.
    // Beside the card, which is where the page shows the task.
    const answer = () => answerTask(task.id, { near: root }).catch((error) => report(root, error));
    const root = card({
      title: task.name,
      status: task.status,
      meta: [
        project && { text: project.name, color: project.color },
        agents,
        attention.since !== undefined && { since: attention.since },
      ],
      label: attention.label || (ask && ask[0]),
      action: ask && { text: ask[1], onClick: attention.kind === 'question' ? answer : open },
      onClick: open,
      ...options,
    });
    root.dataset.taskId = task.id;
    return root;
  };
  return { ui: Object.freeze({ card, taskCard, place }), style, box };
}`;
