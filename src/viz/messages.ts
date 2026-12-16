import type { VizAction, VizFrameMessage, VizRect } from './types';

/** Longest id, and longest text, a visualization may send. */
const MAX_ID = 200;
const MAX_TEXT = 20_000;

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null;
}

function id(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value.length <= MAX_ID ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT
    ? value
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A box of four finite numbers, its size not negative; the bridge sends nothing else. */
function rect(value: unknown): VizRect | null {
  if (!isFields(value)) return null;
  const { left, top, width, height } = value;
  if (!finite(left) || !finite(top) || !finite(width) || !finite(height)) return null;
  return width >= 0 && height >= 0 ? { left, top, width, height } : null;
}

/** Where the page drew the task is optional; a box it did send has to be one. */
function parseAnswerTask(raw: Fields, taskId: string): VizAction | null {
  if (raw.near === undefined) return { action: 'answerTask', taskId };
  const near = rect(raw.near);
  return near ? { action: 'answerTask', taskId, near } : null;
}

function parseNewTask(raw: Fields): VizAction | null {
  const projectId = id(raw.projectId);
  const prompt = text(raw.prompt);
  if (!projectId || !prompt) return null;
  if (raw.name === undefined) return { action: 'newTask', projectId, prompt };
  const name = id(raw.name)?.trim();
  return name ? { action: 'newTask', projectId, prompt, name } : null;
}

/** Every field may be left out, or a project be null: the panel then opens as it would from the app. */
function parseOpenNewTask(raw: Fields): VizAction | null {
  const projectId =
    raw.projectId === undefined || raw.projectId === null ? undefined : id(raw.projectId);
  const prompt = raw.prompt ?? '';
  if (projectId === null || typeof prompt !== 'string' || prompt.length > MAX_TEXT) return null;
  return { action: 'openNewTask', prompt, ...(projectId ? { projectId } : {}) };
}

function parseAction(raw: unknown): VizAction | null {
  if (!isFields(raw)) return null;
  if (raw.action === 'newTask') return parseNewTask(raw);
  if (raw.action === 'openNewTask') return parseOpenNewTask(raw);
  const taskId = id(raw.taskId);
  if (!taskId) return null;
  if (raw.action === 'answerTask') return parseAnswerTask(raw, taskId);
  if (raw.action === 'openTask' || raw.action === 'finishTask' || raw.action === 'stopAgent')
    return { action: raw.action, taskId };
  const message = raw.action === 'sendMessage' ? text(raw.text) : null;
  return message ? { action: 'sendMessage', taskId, text: message } : null;
}

/**
 * Reads a message from a visualization's frame. The page is untrusted, so
 * anything that is not exactly one of the known messages is dropped: null.
 */
export function parseFrameMessage(data: unknown): VizFrameMessage | null {
  if (!isFields(data) || data.pcViz !== 1) return null;
  if (data.type === 'ready' || data.type === 'close') return { type: data.type };
  if (data.type !== 'action' || typeof data.id !== 'number' || !Number.isSafeInteger(data.id))
    return null;
  const action = parseAction(data.action);
  return action ? { type: 'action', id: data.id, action } : null;
}
