import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HelpDialog } from './HelpDialog';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));

let dispose: (() => void) | undefined;

beforeEach(() => {
  dispose = render(() => <HelpDialog open onClose={vi.fn()} />, document.body);
});

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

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
