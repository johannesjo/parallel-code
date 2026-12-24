import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetAllBindings } from '../store/keybindings';
import { HelpDialog } from './HelpDialog';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));

let dispose: (() => void) | undefined;

beforeEach(() => {
  dispose = render(() => <HelpDialog open onClose={vi.fn()} />, document.body);
});

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  resetAllBindings();
});

const key = (description: string) =>
  document.querySelector<HTMLElement>(`.keybinding-key[aria-label^="${description}:"]`);
const answer = (label: string) =>
  [...document.querySelectorAll('button')].find((button) => button.textContent === label);
function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  document.activeElement?.dispatchEvent(event);
  return event;
}

it('explains a shortcut on a line below its name', () => {
  const name = [...document.querySelectorAll('span')].find(
    (el) => el.textContent === 'Go to the next task that needs you',
  );
  expect(name?.nextElementSibling?.textContent).toBe(
    'Then to stopped ones. Hold to pick any task.',
  );
});

it('names the preset picker, which has no visible label', () => {
  expect(document.querySelector('select')?.getAttribute('aria-label')).toBe('Shortcut preset');
});

it('keeps the keyboard on the key that got a new shortcut', () => {
  key('Narrow or widen the sidebar')?.click();
  press({ key: 'F9' });
  const changed = key('Narrow or widen the sidebar');
  expect(changed?.textContent).toBe('F9');
  expect(document.activeElement).toBe(changed);
});

it('lets the keyboard answer the question about keys already in use', () => {
  key('Narrow or widen the sidebar')?.focus();
  key('Narrow or widen the sidebar')?.click();
  press({ key: '/', ctrlKey: true });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    'Already used by “Show keyboard shortcuts”',
  );
  press({ key: 'Tab' });
  expect(document.activeElement).toBe(answer('Override'));
  // The browser clicks the button for these, unless they are taken as the new shortcut.
  expect(press({ key: 'Enter' }).defaultPrevented).toBe(false);
  expect(press({ key: ' ' }).defaultPrevented).toBe(false);
  answer('Override')?.click();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  const changed = key('Narrow or widen the sidebar');
  expect(changed?.textContent).toBe('Ctrl + /');
  expect(document.activeElement).toBe(changed);
});

it('goes back to the key on Escape at that question', () => {
  key('Narrow or widen the sidebar')?.click();
  press({ key: '/', ctrlKey: true });
  answer('Override')?.focus();
  press({ key: 'Escape' });
  expect(document.querySelector('[role="alert"]')).toBeNull();
  const kept = key('Narrow or widen the sidebar');
  expect(kept?.textContent).toBe('Ctrl + B');
  expect(document.activeElement).toBe(kept);
});

it('takes other keys as a new try after that question', () => {
  key('Narrow or widen the sidebar')?.click();
  press({ key: '/', ctrlKey: true });
  press({ key: 'F9' });
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(key('Narrow or widen the sidebar')?.textContent).toBe('F9');
});
