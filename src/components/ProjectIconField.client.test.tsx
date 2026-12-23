import { render } from 'solid-js/web';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectIconId } from '../lib/project-icon';
import { ProjectIconField } from './ProjectIconField';

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function noIconButton(icon: ProjectIconId | undefined): HTMLButtonElement {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => <ProjectIconField icon={icon} color="#93ceec" onChange={() => {}} />,
    host,
  );
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'No icon');
  if (!button) throw new Error('The No icon button was not rendered');
  return button;
}

describe('ProjectIconField', () => {
  // Every other choice is a 28px square, and this label does not fit one.
  it.each([undefined, 'terminal'] as const)(
    'makes "No icon" as wide as its label while the icon is %s',
    (icon) => {
      const button = noIconButton(icon);
      expect(button.style.width).toBe('auto');
      expect(button.getAttribute('aria-pressed')).toBe(String(icon === undefined));
    },
  );
});
