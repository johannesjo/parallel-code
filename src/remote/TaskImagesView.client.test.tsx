import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { fetchTaskImage, fetchTaskImages } from './api';
import { TaskImagesView } from './TaskImagesView';

vi.mock('./api', () => ({
  fetchTaskImages: vi.fn(),
  fetchTaskImage: vi.fn(async () => 'data:image/png;base64,AQID'),
}));

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function mount() {
  dispose = render(() => <TaskImagesView taskId="t1" reloadToken={0} />, container);
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
});
afterEach(() => {
  dispose?.();
  container.remove();
});

it('lists the task folder images and downloads only the one the user opens', async () => {
  vi.mocked(fetchTaskImages).mockResolvedValue([
    { path: '.playwright-mcp/login.png', modifiedAt: Date.now() },
    { path: 'shots/home.png', modifiedAt: Date.now() - 2 * 3_600_000 },
  ]);
  await mount();
  expect(fetchTaskImages).toHaveBeenCalledWith('t1');
  const rows = [...container.querySelectorAll<HTMLButtonElement>('.mobile-diff-file-head')];
  expect(rows.map((row) => row.textContent)).toEqual([
    '.playwright-mcp/login.pngjust now',
    'shots/home.png2h',
  ]);
  expect(fetchTaskImage).not.toHaveBeenCalled();
  rows[1].click();
  await settle();
  expect(fetchTaskImage).toHaveBeenCalledWith('t1', 'shots/home.png');
  container.querySelector<HTMLButtonElement>('.mobile-image-button')?.click();
  await settle();
  expect(container.querySelector('[role="dialog"][aria-label="shots/home.png"]')).not.toBeNull();
});

it('says when the task has no images yet', async () => {
  vi.mocked(fetchTaskImages).mockResolvedValue([]);
  await mount();
  expect(container.textContent).toContain("No images in this task's folder yet.");
});

it("shows why the images couldn't be listed", async () => {
  vi.mocked(fetchTaskImages).mockRejectedValue(new Error('Task not found'));
  await mount();
  expect(container.textContent).toContain('Task not found');
});
