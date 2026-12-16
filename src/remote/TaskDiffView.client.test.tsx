import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { fetchTaskDiff, fetchTaskImage } from './api';
import { TaskDiffView } from './TaskDiffView';

vi.mock('./api', () => ({
  fetchTaskDiff: vi.fn(),
  fetchTaskImage: vi.fn(async () => 'data:image/png;base64,AQID'),
}));

const DIFF = [
  'diff --git a/shots/home.png b/shots/home.png',
  'new file mode 100644',
  'Binary files /dev/null and b/shots/home.png differ',
  'diff --git a/old.png b/old.png',
  'deleted file mode 100644',
  'Binary files a/old.png and /dev/null differ',
  'diff --git a/data.bin b/data.bin',
  'Binary files a/data.bin and b/data.bin differ',
  '',
].join('\n');

let container: HTMLDivElement;
let dispose: () => void;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(fetchTaskDiff).mockResolvedValue({ diff: DIFF, truncated: false });
  container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskDiffView taskId="t1" />, container);
  await settle();
});
afterEach(() => {
  dispose();
  container.remove();
});

function expand(path: string) {
  const heads = [...container.querySelectorAll<HTMLButtonElement>('.mobile-diff-file-head')];
  heads.find((head) => head.textContent?.includes(path))?.click();
}

it('shows a changed image in place of its binary diff and opens it full screen', async () => {
  expand('shots/home.png');
  await settle();
  expect(fetchTaskImage).toHaveBeenCalledWith('t1', 'shots/home.png');
  container.querySelector<HTMLButtonElement>('.mobile-image-button')?.click();
  await settle();
  const viewer = container.querySelector('[role="dialog"][aria-label="shots/home.png"]');
  expect(viewer?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AQID');
});

it('keeps deleted images and other binary files as a note', async () => {
  for (const path of ['old.png', 'data.bin']) {
    expand(path);
    await settle();
    expect(container.textContent).toContain('Binary file not shown.');
  }
  expect(fetchTaskImage).not.toHaveBeenCalled();
});

it('closes the full-screen image on the back gesture and stays on the task', async () => {
  window.location.hash = '#task=t1';
  expand('shots/home.png');
  await settle();
  container.querySelector<HTMLButtonElement>('.mobile-image-button')?.click();
  await settle();
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  window.history.back();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(window.location.hash).toBe('#task=t1');
});
