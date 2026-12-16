import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CloudHandoffDialog } from './CloudHandoffDialog';
import { ApiError, fetchCloudHandoff, startCloudHandoff } from './api';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  fetchCloudHandoff: vi.fn(),
  startCloudHandoff: vi.fn(),
}));

let host: HTMLDivElement;
let dispose: (() => void) | undefined;
const onClose = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  host.remove();
});

function mount() {
  dispose = render(() => <CloudHandoffDialog taskId="t1" onClose={onClose} />, host);
}

const button = (label: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === label);

const AVAILABLE = {
  available: true as const,
  prompt: 'Continue this task: Fix login\nThe branch has the work so far.',
  branchName: 'task/fix-login',
  canPush: true,
};

it('starts with the edited prompt, pushing first by default, then says where to follow it', async () => {
  vi.mocked(fetchCloudHandoff).mockResolvedValue(AVAILABLE);
  vi.mocked(startCloudHandoff).mockResolvedValue();
  mount();
  const field = await vi.waitFor(() => {
    const el = host.querySelector('textarea');
    if (!el) throw new Error('prompt not loaded');
    return el;
  });
  expect(field.value).toBe(AVAILABLE.prompt);
  field.value = 'Finish the login tests.';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  button('Start cloud session')?.click();
  await vi.waitFor(() => expect(host.textContent).toContain('claude.ai/code'));
  expect(startCloudHandoff).toHaveBeenCalledWith('t1', {
    prompt: 'Finish the login tests.',
    push: true,
    commit: false,
  });
  expect(onClose).not.toHaveBeenCalled();
});

it('skips the push when the user unticks it', async () => {
  vi.mocked(fetchCloudHandoff).mockResolvedValue(AVAILABLE);
  vi.mocked(startCloudHandoff).mockResolvedValue();
  mount();
  const box = await vi.waitFor(() => {
    const el = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!el) throw new Error('not loaded');
    return el;
  });
  box.click();
  button('Start cloud session')?.click();
  await vi.waitFor(() => expect(startCloudHandoff).toHaveBeenCalled());
  expect(vi.mocked(startCloudHandoff).mock.calls[0][1].push).toBe(false);
});

it('explains why a task cannot continue in the cloud, and offers nothing to start', async () => {
  vi.mocked(fetchCloudHandoff).mockResolvedValue({
    available: false,
    reason: 'Only Claude Code tasks outside Docker can continue in the cloud.',
  });
  mount();
  await vi.waitFor(() => expect(host.textContent).toContain('Only Claude Code tasks'));
  expect(button('Start cloud session')).toBeUndefined();
});

it('keeps the dialog open with the error when the push fails', async () => {
  vi.mocked(fetchCloudHandoff).mockResolvedValue(AVAILABLE);
  vi.mocked(startCloudHandoff).mockRejectedValue(
    new ApiError('Error: rejected (non-fast-forward)', 500),
  );
  mount();
  await vi.waitFor(() => expect(button('Start cloud session')).toBeDefined());
  button('Start cloud session')?.click();
  await vi.waitFor(() => expect(host.textContent).toContain('non-fast-forward'));
  expect(button('Start cloud session')).toBeDefined();
});

it('shows the files that appeared after a refused commit, leaving them out by default', async () => {
  vi.mocked(fetchCloudHandoff)
    .mockResolvedValueOnce({
      ...AVAILABLE,
      uncommitted: { count: 1, untracked: 0, paths: ['a.ts'] },
    })
    .mockResolvedValue({
      ...AVAILABLE,
      uncommitted: { count: 2, untracked: 1, paths: ['a.ts', '.env'] },
    });
  vi.mocked(startCloudHandoff).mockRejectedValueOnce(
    new ApiError('New file .env appeared since this opened.', 500),
  );
  mount();
  await vi.waitFor(() => expect(button('Start cloud session')).toBeDefined());
  button('Start cloud session')?.click();
  await vi.waitFor(() => expect(host.textContent).toContain('a.ts, .env'));
  expect(host.textContent).toContain('appeared since this opened');
  const commit = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
    (input) => input.parentElement?.textContent?.includes('Commit'),
  );
  expect(commit?.checked).toBe(false);
});

it('keeps the form and the edited prompt when the reload after a failed start fails too', async () => {
  vi.mocked(fetchCloudHandoff)
    .mockResolvedValueOnce(AVAILABLE)
    .mockRejectedValue(new TypeError('Failed to fetch'));
  vi.mocked(startCloudHandoff).mockRejectedValue(new TypeError('Failed to fetch'));
  mount();
  const field = await vi.waitFor(() => {
    const el = host.querySelector('textarea');
    if (!el) throw new Error('prompt not loaded');
    return el;
  });
  field.value = 'Finish the login tests.';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  button('Start cloud session')?.click();
  await vi.waitFor(() => expect(fetchCloudHandoff).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(button('Start cloud session')?.disabled).toBe(false));
  expect(host.querySelector('textarea')?.value).toBe('Finish the login tests.');
  expect(host.textContent?.split('Failed to fetch')).toHaveLength(2);
});

it('asks for a desktop update when the route is missing', async () => {
  vi.mocked(fetchCloudHandoff).mockRejectedValue(new ApiError('forbidden', 403));
  mount();
  await vi.waitFor(() => expect(host.textContent).toContain('Update Parallel Code'));
});

it('offers to commit the uncommitted changes, and sends the choice', async () => {
  vi.mocked(fetchCloudHandoff).mockResolvedValue({
    ...AVAILABLE,
    uncommitted: { count: 3, untracked: 0, paths: ['a.ts', 'b.ts'] },
  });
  vi.mocked(startCloudHandoff).mockResolvedValue();
  mount();
  await vi.waitFor(() =>
    expect(host.textContent).toContain('Commit 3 uncommitted changed files (a.ts, b.ts, …) first'),
  );
  button('Start cloud session')?.click();
  await vi.waitFor(() => expect(startCloudHandoff).toHaveBeenCalled());
  expect(vi.mocked(startCloudHandoff).mock.calls[0][1]).toMatchObject({ push: true, commit: true });
});

it('links the last cloud session', async () => {
  vi.mocked(fetchCloudHandoff).mockResolvedValue({
    ...AVAILABLE,
    sessionUrl: 'https://claude.ai/code/session_a',
  });
  mount();
  const link = await vi.waitFor(() => {
    const el = host.querySelector('a');
    if (!el) throw new Error('not loaded');
    return el;
  });
  expect(link.getAttribute('href')).toBe('https://claude.ai/code/session_a');
});

it('switches the prompt when the user leaves the changes behind', async () => {
  vi.mocked(fetchCloudHandoff).mockResolvedValue({
    ...AVAILABLE,
    prompt: 'committing',
    prompts: { committing: 'committing', leavingBehind: 'leaving behind' },
    uncommitted: { count: 1, untracked: 0, paths: ['a.ts'] },
  });
  vi.mocked(startCloudHandoff).mockResolvedValue();
  mount();
  const field = await vi.waitFor(() => {
    const el = host.querySelector('textarea');
    if (!el) throw new Error('not loaded');
    return el;
  });
  expect(field.value).toBe('committing');
  const commitBox = [...host.querySelectorAll('label')]
    .find((l) => l.textContent?.includes('uncommitted'))
    ?.querySelector('input');
  commitBox?.click();
  expect(host.querySelector('textarea')?.value).toBe('leaving behind');
  button('Start cloud session')?.click();
  await vi.waitFor(() => expect(startCloudHandoff).toHaveBeenCalled());
  expect(vi.mocked(startCloudHandoff).mock.calls[0][1]).toMatchObject({
    prompt: 'leaving behind',
    commit: false,
  });
});
