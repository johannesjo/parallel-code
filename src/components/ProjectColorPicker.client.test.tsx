import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { PROJECT_COLORS } from '../store/store';
import { ProjectColorPicker } from './ProjectColorPicker';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

it('leaves the outline of every colour to the focus ring', () => {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => <ProjectColorPicker color={PROJECT_COLORS[2].color} onChange={() => {}} />,
    host,
  );
  const colours = [...host.querySelectorAll('button')];
  expect(colours).toHaveLength(PROJECT_COLORS.length);
  expect(colours.map((colour) => colour.getAttribute('aria-pressed'))).toContain('true');
  // An inline outline, `none` included, wins over the ring that styles.css draws.
  expect(colours.map((colour) => colour.style.outline)).toEqual(colours.map(() => ''));
});
