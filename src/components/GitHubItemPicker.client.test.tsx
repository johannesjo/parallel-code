import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GH_LOGGED_OUT_MESSAGE } from '../../electron/shared/gh-login';
import { listGitHubWorkItems } from '../store/github';
import { logInToGitHub } from '../store/github-login';
import { GitHubItemPicker } from './GitHubItemPicker';

vi.mock('../store/github', () => ({ listGitHubWorkItems: vi.fn() }));
vi.mock('../store/github-login', () => ({ logInToGitHub: vi.fn() }));

const failure = (reason: string) =>
  new Error(`Error invoking remote method 'list_github_work_items': Error: ${reason}`);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? '';
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === name);

let dispose: () => void;
const mount = async () => {
  dispose = render(
    () => <GitHubItemPicker projectRoot="/repo" onPick={() => {}} />,
    document.body.appendChild(document.createElement('div')),
  );
  await flush();
};
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  dispose();
  document.body.replaceChildren();
});

it('offers to log in when gh is logged out, and lists the items on Retry', async () => {
  vi.mocked(listGitHubWorkItems)
    .mockRejectedValueOnce(failure(GH_LOGGED_OUT_MESSAGE))
    .mockResolvedValueOnce([
      {
        kind: 'issue',
        number: 12,
        title: 'Show wind',
        url: 'https://github.com/o/r/issues/12',
        author: 'demo',
        updatedAt: '',
        labels: [],
      },
    ]);
  await mount();
  expect(alertText()).toMatch(/^GitHub CLI is not logged in/);
  button('Log in')?.click();
  expect(logInToGitHub).toHaveBeenCalledOnce();

  button('Retry')?.click();
  // On the button, as a line of its own would move the form around it.
  expect(alertText()).toMatch(/Loading…$/);
  expect(document.body.textContent).not.toContain('Loading from GitHub…');
  await flush();
  expect(alertText()).toBe('');
  expect(document.body.textContent).toContain('Show wind');
});

it('offers no login for another failure', async () => {
  vi.mocked(listGitHubWorkItems).mockRejectedValue(failure('GitHub CLI timed out.'));
  await mount();
  expect(alertText()).toMatch(/^GitHub CLI timed out\./);
  expect(button('Log in')).toBeUndefined();
  expect(button('Retry')).toBeDefined();
});
