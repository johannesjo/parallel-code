import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { CompareDialog } from './CompareDialog';

const state = vi.hoisted(() => ({ saveRun: () => {} }));
vi.mock('./store', async () => {
  const { createStore } = await import('solid-js/store');
  const run = { id: 'run', instruction: 'Tighten the intro' };
  const [documentStore, setStore] = createStore({ compareRunId: 'run', runs: { run } });
  state.saveRun = () => setStore('runs', { run: { ...run } });
  return {
    documentStore,
    reviewableRuns: () => [documentStore.runs.run],
    closeDocumentCompare: vi.fn(),
  };
});
vi.mock('./workspace-ui', () => ({ closeTopCompareForm: vi.fn() }));
vi.mock('./CompareView', () => ({ CompareView: () => <textarea aria-label="Note" /> }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

it('leaves the keyboard in a note while another one is saved', async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  dispose = render(() => <CompareDialog />, document.body);
  await frame();
  expect(document.activeElement?.className).toContain('docws-compare-dialog');
  const note = document.querySelector('textarea');
  note?.focus();
  state.saveRun();
  await frame();
  expect(document.activeElement).toBe(note);
});
