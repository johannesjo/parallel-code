import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { setStore } from '../../store/core';
import { TourModelSelect } from './TourModelSelect';

// Codex lists its models once per session, so this file owns that first load.
const codexList = vi.hoisted(() => ({
  arrive: (_models: unknown): void => undefined,
}));
vi.mock('../../lib/ipc', () => ({
  invoke: vi.fn(
    () =>
      new Promise((resolve) => {
        codexList.arrive = resolve;
      }),
  ),
}));

/** The row the select shows; happy-dom's `selectedOptions` goes stale after a change. */
const shown = (select: HTMLSelectElement) => select.options[select.selectedIndex]?.textContent;
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore({ askCodeProvider: 'claude', askCodeModel: 'sonnet' });
});

it("shows the Codex CLI's own default once the models arrive, not the first Codex row", async () => {
  setStore({ askCodeProvider: 'codex', askCodeModel: '' });
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <TourModelSelect />, host);
  const select = host.querySelector('select');
  if (!select) throw new Error('No tour model select');
  expect(shown(select)).toBe('Codex');

  codexList.arrive([
    { slug: 'gpt-5.5', displayName: 'GPT-5.5' },
    { slug: 'gpt-5.6-luna', displayName: 'GPT-5.6-Luna', isDefault: true },
  ]);

  await vi.waitFor(() => expect(shown(select)).toBe('GPT-5.6-Luna'));
  // The stand-in row naming only the provider is gone once a real row matches.
  expect([...select.options].map((option) => option.textContent)).not.toContain('Codex');
});
