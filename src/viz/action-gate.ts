import type { VizAction } from './types';

/** SHA-256 of a page, as hex: what a permission is tied to. */
export async function pageDigest(html: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Actions that only move the user to a place where they decide themselves. */
const ONLY_NAVIGATE: ReadonlySet<VizAction['action']> = new Set([
  'openTask',
  'finishTask',
  'answerTask',
  'openNewTask',
]);

/**
 * Whether an action changes what agents do. Opening a task, its Finish dialog,
 * the answer panel or a filled-in New Task panel starts nothing until the user
 * says so there.
 */
export function needsPermission(action: VizAction): boolean {
  return !ONLY_NAVIGATE.has(action.action);
}

/** Allows `max` calls per `windowMs`; `take()` is false once the budget is spent. */
export function createRateLimit(max: number, windowMs: number, now = Date.now): () => boolean {
  let recent: number[] = [];
  return () => {
    const time = now();
    recent = recent.filter((at) => time - at < windowMs);
    if (recent.length >= max) return false;
    recent.push(time);
    return true;
  };
}

export interface ActionGateOptions {
  /** A page that ships with the app acts without asking. */
  trusted: boolean;
  /** Whether the user already allowed this exact page to act. */
  isAllowed(): Promise<boolean>;
  /** Asks the user, naming the action that prompted it; resolves true once they allow it, and records that. */
  ask(action: VizAction): Promise<boolean>;
  perform(action: VizAction): Promise<unknown>;
  /** Budget for actions that need permission: false once this one would exceed it. */
  take(action: VizAction): boolean;
}

/**
 * Runs a visualization's actions behind the user's one-time permission. While
 * the question is open, further actions wait for the same answer instead of
 * asking again.
 */
export function createActionGate(
  options: ActionGateOptions,
): (action: VizAction) => Promise<unknown> {
  let asking: Promise<boolean> | undefined;
  // A no holds until the page is opened again: one that asked in a loop could
  // wear the user down, or keep the question in front of the way out.
  let declined = false;
  const askOnce = (action: VizAction) => {
    asking ??= options
      .ask(action)
      .then((allowed) => {
        declined = !allowed;
        return allowed;
      })
      .finally(() => (asking = undefined));
    return asking;
  };
  const permitted = async (action: VizAction) =>
    (await options.isAllowed()) || (!declined && (await askOnce(action)));
  return async (action) => {
    if (needsPermission(action) && !options.trusted) {
      if (!(await permitted(action))) throw new Error('Not allowed to act on agents.');
      if (!options.take(action)) throw new Error('Too many actions in a short time. Try later.');
    }
    return options.perform(action);
  };
}
