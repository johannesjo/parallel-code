import { batch, createSignal } from 'solid-js';
import { setStore } from './core';
import type { AppStore } from './types';

/** A button on a timed notice, e.g. to open what just finished. */
export interface NotificationAction {
  /** Read reactively, so a getter can follow state that changes while the notice is up. */
  readonly label: string;
  run: () => void;
  /** False once the button would do nothing, e.g. because its task was closed. Read
   *  reactively; the list of recent messages offers buttons long after their notice. */
  available?: () => boolean;
}

type NotificationTone = AppStore['notificationTone'];

/** A message as the list of recent ones shows it. */
interface RecentNotification {
  message: string;
  tone: NotificationTone;
  action: NotificationAction | null;
  shownAt: number;
}

interface TimedNotice extends RecentNotification {
  /** Runs down only while the notice is on screen and nobody is on it. */
  leftMs: number;
}

export const NOTIFICATION_DEFAULT_MS = 3000;
/** Failures, and other messages the user must act on, stay up longer than a passing
 *  status message. `tone: 'error'` implies it. */
export const NOTIFICATION_ERROR_MS = 10_000;
const RECENT_LIMIT = 20;
/** What Electron puts before an error from the main process; it tells the user nothing. */
const REMOTE_ERROR_PREFIX = /(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/g;

// Kept out of the store: the store is saved, and a function cannot be.
const [action, setAction] = createSignal<NotificationAction | null>(null);
/** The button, unless it would do nothing any more. */
export const usableAction = (button: NotificationAction | null): NotificationAction | null =>
  button?.available?.() === false ? null : button;
/** The current notice's button, if it has one. */
export const notificationAction = (): NotificationAction | null => usableAction(action());

const [recent, setRecent] = createSignal<readonly RecentNotification[]>([]);
/** The last messages, newest first, each once; gone when the app closes. */
export const recentNotifications = recent;

/** Failures a newer one replaced before their time was up. */
const [cutShort, setCutShort] = createSignal<readonly string[]>([]);
/** How many of them the failure on screen follows, so it can point to the list. */
export const earlierFailures = (): number => cutShort().length;

// What there is to show, topmost first: a passing message covers a failure only for its
// own time, and both cover ongoing work.
let passing: TimedNotice | null = null;
let failure: TimedNotice | null = null;
let progressMessage: string | null = null;

/** The timed notice on screen, and its clock. */
let shown: TimedNotice | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let startedAt = 0;

const holds = { pointer: false, focus: false };
const isHeld = () => shown !== null && (holds.pointer || holds.focus);
/** Came in while someone was on the notice; shown once they leave it. */
let waiting: TimedNotice[] = [];

export function showNotification(
  text: string,
  opts?: { durationMs?: number; tone?: 'success' | 'error'; action?: NotificationAction },
): void {
  const message = text.replace(REMOTE_ERROR_PREFIX, '');
  const tone = opts?.tone ?? null;
  const notice: TimedNotice = {
    message,
    tone,
    action: opts?.action ?? null,
    shownAt: Date.now(),
    leftMs:
      opts?.durationMs ?? (tone === 'error' ? NOTIFICATION_ERROR_MS : NOTIFICATION_DEFAULT_MS),
  };
  batch(() => {
    setRecent((list) =>
      [notice, ...list.filter((old) => old.message !== message)].slice(0, RECENT_LIMIT),
    );
    waiting.push(notice);
    if (!isHeld()) update();
  });
}

/** Sets (or with null, ends) a notice that stays up until the work it
 *  describes finishes. Timed notices show over it and then give way back. */
export function showProgressNotification(message: string | null): void {
  progressMessage = message;
  if (!shown) update();
}

/** Takes down the notice on screen, as the user asked; one it covered shows again. */
export function clearNotification(): void {
  batch(() => {
    if (shown) end(shown);
    // A dismissed progress notice returns with its next update.
    else progressMessage = null;
    update();
  });
}

/** Takes down every timed notice, for the list of recent messages that has them all. */
export function clearTimedNotifications(): void {
  batch(() => {
    passing = null;
    failure = null;
    waiting = [];
    setCutShort([]);
    update();
  });
}

/** Stops the notice's clock while the pointer or the keyboard focus is on it. */
export function holdNotification(by: 'pointer' | 'focus', on: boolean): void {
  if (holds[by] === on) return;
  holds[by] = on;
  if (isHeld()) stopClock();
  else update();
}

/** Puts on screen what is due, and runs its clock unless someone is on it. */
function update(): void {
  stopClock();
  for (const notice of waiting.splice(0)) admit(notice);
  const next = passing ?? failure;
  // The pointer was on another notice; on this one it counts once it moves.
  if (next !== shown) holds.pointer = false;
  shown = next;
  if (!isHeld()) startClock();
  batch(() => {
    setStore({
      notification: next?.message ?? progressMessage,
      notificationBusy: next === null && progressMessage !== null,
      notificationTone: next?.tone ?? null,
    });
    // A button belongs to the notice it came with; any change of notice drops it.
    setAction(next?.action ?? null);
  });
}

/** A new failure takes the place of whatever is up; any other message only of its kind. */
function admit(notice: TimedNotice): void {
  if (notice.tone !== 'error') {
    passing = notice;
    return;
  }
  const replaced = failure ? [failure.message] : [];
  setCutShort((list) => [...list, ...replaced].filter((message) => message !== notice.message));
  failure = notice;
  passing = null;
}

/** The notice had its time, or was dismissed. */
function end(notice: TimedNotice): void {
  if (notice === passing) {
    passing = null;
    // The failure it covered may have had a moment left: too short to be read again.
    if (failure) failure.leftMs = Math.max(failure.leftMs, NOTIFICATION_DEFAULT_MS);
    return;
  }
  failure = null;
  setCutShort([]);
}

function startClock(): void {
  const notice = shown;
  if (!notice || timer) return;
  startedAt = performance.now();
  timer = setTimeout(() => {
    timer = null;
    batch(() => {
      end(notice);
      update();
    });
  }, notice.leftMs);
}

function stopClock(): void {
  if (!shown || !timer) return;
  clearTimeout(timer);
  timer = null;
  shown.leftMs -= performance.now() - startedAt;
}
