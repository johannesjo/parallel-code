import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { ToolbarPopover } from './ToolbarPopover';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it('opens in the top layer, so the overlays floating over the document cannot cover it', () => {
  const show = vi.spyOn(HTMLElement.prototype, 'showPopover');
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <ToolbarPopover label="Tour options" icon={<span />}>
        {() => (
          <label>
            <input type="checkbox" /> Check against the code
          </label>
        )}
      </ToolbarPopover>
    ),
    host,
  );
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Tour options"]');
  trigger?.click();

  const panel = host.querySelector('[role="dialog"][aria-label="Tour options"]');
  expect(panel?.getAttribute('popover')).toBe('manual');
  expect(show.mock.contexts).toHaveLength(1);
  expect(show.mock.contexts[0]).toBe(panel);
  // Still next to its trigger in the page, so Tab walks from the trigger into it.
  expect(trigger?.nextElementSibling).toBe(panel);

  // Closing drops the panel; opening again lifts the new one too.
  trigger?.click();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  trigger?.click();
  const reopened = host.querySelector('[role="dialog"][aria-label="Tour options"]');
  expect(reopened).not.toBe(panel);
  expect(show.mock.contexts).toHaveLength(2);
  expect(show.mock.contexts[1]).toBe(reopened);
});
