import { createRoot, createSignal } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createRenderedBlocks } from './use-blocks';

// Highlighting finishes only when a test says so, as a cold highlighter would.
const pending = vi.hoisted(() => [] as Array<() => void>);
const highlighter = vi.hoisted(() => ({ warm: false }));
vi.mock('../lib/shiki-highlighter', () => ({
  isHighlighterWarm: () => highlighter.warm,
  highlightLines: (code: string) =>
    new Promise<string[]>((resolve) =>
      pending.push(() =>
        resolve(code.split('\n').map((line) => `<span style="color:red">${line}</span>`)),
      ),
    ),
}));

const disposers: Array<() => void> = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  pending.length = 0;
  highlighter.warm = false;
});

function mount(initial: string) {
  const [source, setSource] = createSignal(initial);
  return createRoot((dispose) => {
    disposers.push(dispose);
    return { ...createRenderedBlocks(source), setSource };
  });
}

function finishHighlighting(): void {
  for (const resolve of pending.splice(0)) resolve();
}

const codeHtml = (r: ReturnType<typeof mount>) => r.blocks()[1]?.html ?? '';
const DOC = '# Doc\n\n```ts\nconst a = 1;\n```\n';

it('shows a document with code before the highlighter is ready, then colours it', async () => {
  const r = mount(DOC);

  await vi.waitFor(() => expect(codeHtml(r)).toContain('const a = 1;'));
  expect(codeHtml(r)).not.toContain('color:red');
  // The blocks are final apart from colour, so nothing waits on highlighting.
  expect(r.rendering()).toBe(false);

  await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  finishHighlighting();
  await vi.waitFor(() => expect(codeHtml(r)).toContain('color:red'));
});

it('keeps coloured code on screen while an edit is highlighted', async () => {
  const r = mount(DOC);
  await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  finishHighlighting();
  await vi.waitFor(() => expect(codeHtml(r)).toContain('color:red'));

  r.setSource(DOC.replace('1', '2'));
  await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  expect(codeHtml(r)).toContain('const a = 1;');
  expect(codeHtml(r)).toContain('color:red');

  finishHighlighting();
  await vi.waitFor(() => expect(codeHtml(r)).toContain('const a = 2;'));
  expect(codeHtml(r)).toContain('color:red');
});

it('colours code without replacing the blocks around it', async () => {
  const r = mount(DOC);
  await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  const heading = r.blocks()[0];

  finishHighlighting();
  await vi.waitFor(() => expect(codeHtml(r)).toContain('color:red'));
  // The same block keeps its DOM, so a selection or loaded image in it stays.
  expect(r.blocks()[0]).toBe(heading);
});

it('drops a colour pass for text that has since changed', async () => {
  const r = mount(DOC);
  await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  const stale = pending.splice(0);

  r.setSource(DOC.replace('1', '2'));
  await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  finishHighlighting();
  await vi.waitFor(() => expect(codeHtml(r)).toContain('const a = 2;'));

  for (const resolve of stale) resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(codeHtml(r)).toContain('const a = 2;');
});

it('shows code coloured straight away once the highlighter is warm', async () => {
  highlighter.warm = true;
  const r = mount(DOC);
  await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  // Nothing uncoloured flashes up while the quick highlight runs.
  expect(r.blocks()).toHaveLength(0);

  finishHighlighting();
  await vi.waitFor(() => expect(codeHtml(r)).toContain('color:red'));
});
