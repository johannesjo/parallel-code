/**
 * `window.parallelCode.ui`: cards a visualization can borrow from the app's
 * board, built inside its frame. A function expression as plain text, for the
 * same reason as the bridge it is part of: keep it free of backticks, `${`
 * and a closing script tag. The bridge calls it with:
 * - `openTask(taskId)`: the page's own action, a Promise.
 * - `projects()`: the projects in the latest data.
 * - `css()`: the cards' stylesheet and the app's theme, sent with the page.
 *
 * Built from `document.createElement` and `textContent` only, so a task name
 * is never read as markup.
 */
export const VIZ_UI_KIT = `({ openTask, projects, css }) => {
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
  let sheet = null;
  // First in the head: a rule of the page's own on the same class comes later and wins.
  const addStyles = () => {
    if (sheet && sheet.isConnected) return;
    sheet = document.createElement('style');
    sheet.textContent = css();
    (document.head || document.documentElement).prepend(sheet);
  };
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = String(text);
    return element;
  };
  const metaRow = (items) => {
    const row = node('div', 'pc-card-meta');
    for (const item of items) {
      const plain = typeof item !== 'object';
      const part = node('span', 'pc-card-meta-item');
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
    addStyles();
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
    const meta = (options.meta || []).filter(Boolean);
    if (meta.length) root.append(metaRow(meta));
    if (options.label || options.action) root.append(askRow(options.label, options.action));
    return root;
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
    const open = () => openTask(task.id).catch((error) => report(root, error));
    const root = card({
      title: task.name,
      status: task.status,
      meta: [project && { text: project.name, color: project.color }, agents],
      label: ask && ask[0],
      action: ask && { text: ask[1], onClick: open },
      onClick: open,
      ...options,
    });
    root.dataset.taskId = task.id;
    return root;
  };
  return Object.freeze({ card, taskCard });
}`;
