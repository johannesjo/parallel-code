import { createRoot, createSignal } from 'solid-js';
import { expect, it } from 'vitest';
import { createHighlightedMarkdown, renderMarkdownWithHighlighting } from './marked-shiki';

it('stays empty when the source empties while an earlier render is still running', async () => {
  const notes = '```ts\nconst a = 1;\n```';
  const [source, setSource] = createSignal<string | undefined>(notes);
  const { html, dispose } = createRoot((dispose) => ({
    html: createHighlightedMarkdown(source),
    dispose,
  }));
  try {
    setSource('');
    // The same render again: once it is done, the first one is too.
    await renderMarkdownWithHighlighting(notes);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(html()).toBe('');
  } finally {
    dispose();
  }
});

it('shows what is done in a task list, although form controls are dropped', async () => {
  const html = await renderMarkdownWithHighlighting('- [x] Read the docs\n- [ ] Write **it**');
  expect(html).not.toContain('<input');
  const list = document.createElement('div');
  list.innerHTML = html;
  expect([...list.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
    '☑\uFE0E Read the docs',
    '☐ Write it',
  ]);
});
