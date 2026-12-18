import { afterEach, expect, it, vi } from 'vitest';
import { withViewTransition, withoutViewTransition } from './viewTransition';

/** Holds each transition's update, as the browser does until it captured the old layout. */
function deferViewTransitions(skipTransition = vi.fn()): (() => void)[] {
  const pending: (() => void)[] = [];
  const start = vi.fn((update: () => void) => {
    pending.push(update);
    return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition };
  });
  Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
  return pending;
}

afterEach(() => {
  Reflect.deleteProperty(document, 'startViewTransition');
});

it('applies a change at once after the transition updates still waiting, in order', () => {
  const browser = deferViewTransitions();
  const log: string[] = [];
  withViewTransition(() => log.push('close'));
  withViewTransition(() => log.push('switch'));
  withoutViewTransition(() => log.push('open'));
  expect(log).toEqual(['close', 'switch', 'open']);
  // The browser calls the updates later; they must not undo the newer change.
  browser.forEach((update) => update());
  expect(log).toEqual(['close', 'switch', 'open']);
});

it('runs a transition update once when nothing applied it early', () => {
  const browser = deferViewTransitions();
  const log: string[] = [];
  withViewTransition(() => log.push('close'));
  browser.forEach((update) => update());
  withoutViewTransition(() => log.push('open'));
  expect(log).toEqual(['close', 'open']);
});

it('ends an animation still playing when a change applies at once', () => {
  const skipTransition = vi.fn();
  const browser = deferViewTransitions(skipTransition);
  withViewTransition(() => undefined);
  browser.forEach((update) => update());
  // Its overlay would otherwise show stale snapshots over the new layout until it ends.
  withoutViewTransition(() => undefined);
  expect(skipTransition).toHaveBeenCalledOnce();
});

it('also applies a transition that an update applied early starts itself', () => {
  deferViewTransitions();
  const log: string[] = [];
  withViewTransition(() => withViewTransition(() => log.push('nested')));
  withoutViewTransition(() => log.push('open'));
  expect(log).toEqual(['nested', 'open']);
});
