import type { VizSnapshot, VizTask } from '../types';
import { STATUS_COLOR, WORK_COLOR } from './colors';
import type { Body } from './model';
import { byUrgency, waits, workOf } from './model';
import { $, pc } from './pc';

interface Part {
  text: string;
  color?: string;
}

const words = (status: string) => status.replace('-', ' ');
const STATUSES = Object.keys(STATUS_COLOR) as (keyof typeof STATUS_COLOR)[];
const colorOf = (status: string) =>
  STATUS_COLOR[STATUSES.find((known) => known === status) ?? 'idle'];

function dot(color: string): HTMLElement {
  const mark = document.createElement('i');
  mark.className = 'dot';
  mark.style.background = color;
  return mark;
}

/**
 * Written only when it changes, so a screen reader hears a new pick once. Each part is
 * a text, after a dot of its colour where it has one; a line with none is hidden.
 */
function write(id: string, parts: Part[]): void {
  const line = $(id);
  const key = JSON.stringify(parts);
  if (line.dataset.key === key) return;
  line.dataset.key = key;
  line.hidden = parts.length === 0;
  line.replaceChildren(
    ...parts.flatMap(({ text, color }, index) => {
      const part = document.createElement('span');
      if (color) part.append(dot(color));
      part.append(text);
      return index ? [' · ', part] : [part];
    }),
  );
}

/** What its agents run beside their turn, as the moonlets show it. */
function runningBeside(task: VizTask): Part[] {
  const work = workOf(task);
  const count = (kind: string, one: string, many: string): Part[] => {
    const n = work.filter((item) => item.kind === kind).length;
    return n ? [{ text: n === 1 ? `1 ${one}` : `${n} ${many}`, color: WORK_COLOR }] : [];
  };
  return [
    ...count('subagent', 'sub-agent', 'sub-agents'),
    ...count('process', 'background command', 'background commands'),
  ];
}

function renderTask(task: VizTask): void {
  const { lines, attention } = task;
  // Why it waits on you, in the app's words.
  const why = attention ? [{ text: attention.label }] : [];
  // Nothing yet says nothing, as on the task board.
  const changed =
    lines && (lines.added || lines.removed)
      ? [{ text: `+${lines.added} −${lines.removed} lines` }]
      : [];
  const status = { text: words(task.status), color: colorOf(task.status) };
  write('facts', [status, ...why, ...changed, ...runningBeside(task)]);
  const agents = task.agents.map((agent) => ({
    text: `${agent.name} ${agent.status}`,
    color: colorOf(agent.status),
  }));
  write('roster', agents);
  $('stop').hidden = task.status !== 'working';
  // One main action: the answer while an agent waits, the task otherwise.
  const asks = attention?.kind === 'question';
  $('answer').hidden = !asks;
  $('open').classList.toggle('pc-button-primary', !asks);
}

function renderProject(projectId: string, data: VizSnapshot): void {
  const tasks = data.tasks.filter((task) => task.projectId === projectId);
  const count = tasks.length;
  write('facts', [{ text: count === 1 ? '1 open task' : `${count || 'No'} open tasks` }]);
  // How many in each state, in the order of the key in the corner.
  const states = STATUSES.flatMap((status) => {
    const many = tasks.filter((task) => task.status === status).length;
    return many ? [{ text: `${many} ${words(status)}`, color: STATUS_COLOR[status] }] : [];
  });
  write('roster', states);
}

/** The details of what is picked; hidden while nothing is. */
export function renderPanel(body: Body | undefined, data: VizSnapshot): void {
  $('panel').hidden = !body;
  if (!body) return;
  const isTask = body.kind === 'task';
  if ($('title').textContent !== body.item.name) $('title').textContent = body.item.name;
  $('task-actions').hidden = !isTask;
  $('new-task').hidden = isTask;
  $('draft').hidden = isTask;
  if (body.kind === 'task') renderTask(body.item);
  else renderProject(body.id, data);
}

/**
 * The app's own task cards: they answer a waiting agent over this page, or open
 * the task, and say there if they cannot.
 */
export function renderAttention(data: VizSnapshot): void {
  const tasks = data.tasks.filter(waits).sort(byUrgency);
  // By what the cards show, not their text: the age on a card counts up by itself.
  const key = JSON.stringify([tasks, data.projects]);
  const list = $('attention');
  if (list.dataset.key === key) return; // keep focus on an unchanged list
  list.dataset.key = key;
  list.hidden = tasks.length === 0;
  $('attention-count').textContent = String(tasks.length);
  $('attention-list').replaceChildren(
    ...tasks.map((task) => {
      const item = document.createElement('li');
      item.append(pc.ui.taskCard(task));
      return item;
    }),
  );
}

/** Every action returns a promise; it rejects when the user said no or the task is gone. */
export function run(promise: Promise<unknown>, done: string, input?: HTMLInputElement): void {
  const status = $('status');
  status.textContent = '';
  promise.then(
    () => {
      status.textContent = done;
      // Only now: what the app refused stays in the field, to send again.
      if (input) input.value = '';
    },
    (error: unknown) => {
      status.textContent = error instanceof Error ? error.message : String(error);
    },
  );
}

/**
 * The key in the corner. Planets wear their project's colour, so a state shows as a
 * shape or a light; a dot marks the ones that have a colour of their own.
 */
export function renderLegend(): void {
  write('legend', [
    { text: 'wake: working' },
    { text: 'beam: needs you', color: STATUS_COLOR['needs-you'] },
    { text: 'ring: done', color: STATUS_COLOR.done },
    { text: 'embers: failed', color: STATUS_COLOR.failed },
    { text: 'dim: idle' },
    { text: 'moonlet: sub-agent or command', color: WORK_COLOR },
  ]);
}
