import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(async () => 'pc-page://token/page.html') }));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));

import { LivePage, runsScripts } from './LivePage';

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('tells a page that runs scripts from one that does not', () => {
  expect(runsScripts('<html><body><script src="app.js"></script></body></html>')).toBe(true);
  expect(runsScripts('<html><body><p>Scripts are described here.</p></body></html>')).toBe(false);
  expect(runsScripts(undefined)).toBe(false);
});

it("waits for a quick edit's copy to reach the original before reloading", async () => {
  vi.useFakeTimers();
  const [content, setContent] = createSignal('<script>one</script>');
  const dispose = render(
    () => <LivePage filePath="/work/page.html" content={content()} quickEdit hidden={false} />,
    document.body,
  );
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  setContent('<script>two</script>');
  // Sooner than main's 700ms sync, the original would still hold the old page.
  await vi.advanceTimersByTimeAsync(700);
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  dispose();
});
