import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { VersionDetail } from './VersionDetail';
import { IPC } from '../../electron/ipc/channels';
import { confirm } from '../lib/dialog';
import { revertDocumentCommit } from './store';
import type { DocumentHistoryEntry } from './types';

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(channel: string, args?: unknown) => Promise<unknown>>(),
}));
vi.mock('../lib/ipc', () => ({ invoke }));
// Under happy-dom the real sanitizer leaves Markdown as plain text, so it passes HTML through.
vi.mock('dompurify', () => {
  const purify = { sanitize: (html: string) => html, addHook: () => {} };
  return { default: Object.assign(() => purify, purify) };
});
vi.mock('../lib/dialog', () => ({ confirm: vi.fn(async () => false) }));
const { project } = vi.hoisted(() => ({
  project: {
    id: 'p1',
    path: '/notes',
    documentPath: 'brief.md',
    quickEditSource: undefined as string | undefined,
  },
}));
vi.mock('../store/projects', () => ({ getProject: () => project }));
vi.mock('./store', () => ({
  documentStore: { projectId: 'p1', snapshot: null },
  activeDocumentPath: () => 'brief.md',
  revertDocumentCommit: vi.fn(async () => true),
}));

const ENTRY: DocumentHistoryEntry = {
  sha: 'abc1234',
  shortSha: 'abc1234',
  subject: 'Tighten the plan',
  body: '',
  author: 'Writer',
  timestamp: 0,
  trailers: {},
  manual: true,
};

const diffOf = (file: string, line: string) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+${line}\n`;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.clearAllMocks();
  project.quickEditSource = undefined;
});

function mount(commitFiles: () => Promise<string[]> = async () => ['brief.md', 'timeline.md']) {
  invoke.mockImplementation(async (channel, args) => {
    if (channel === IPC.GetDocumentHistory) return [ENTRY];
    if (channel === IPC.GetDocumentAtCommit)
      return '# Brief\n\n<img src="before.png" alt="Before">\n';
    if (channel === IPC.ReadImageFile) return 'data:image/png;base64,AAAA';
    if (channel === IPC.GetDocumentCommitFiles) return commitFiles();
    if (channel === IPC.GetDocumentDiff) {
      const file = (args as { documentPath: string }).documentPath;
      return diffOf(file, file === 'brief.md' ? 'Sharper brief.' : 'Ship in July.');
    }
    return null;
  });
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => <VersionDetail entry={ENTRY} documentPath="brief.md" onReverted={() => {}} />,
    host,
  );
  return host;
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(label),
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

it('shows every file a commit changed, each with its diff', async () => {
  const host = mount();
  await vi.waitFor(() => expect(host.textContent).toContain('timeline.md'));
  await vi.waitFor(() =>
    expect(host.querySelector('.docws-diff')?.textContent).toContain('Sharper brief.'),
  );

  button(host, 'timeline.md').click();
  await vi.waitFor(() =>
    expect(host.querySelector('.docws-diff')?.textContent).toContain('Ship in July.'),
  );
});

it('names every file in the revert confirmation, and cancelling reverts nothing', async () => {
  const host = mount();
  await vi.waitFor(() => expect(button(host, 'Undo this change').disabled).toBe(false));
  button(host, 'Undo this change').click();
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
  const message = vi.mocked(confirm).mock.calls[0][0];
  expect(message).toContain('brief.md');
  expect(message).toContain('timeline.md');
  expect(revertDocumentCommit).not.toHaveBeenCalled();
});

it('still offers Undo when the changed files cannot be listed', async () => {
  const host = mount(async () => {
    throw new Error('git failed');
  });
  await vi.waitFor(() => expect(host.textContent).toContain('git failed'));
  expect(button(host, 'Undo this change').disabled).toBe(false);
  button(host, 'Undo this change').click();
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(vi.mocked(confirm).mock.calls[0][0]).toContain('Tighten the plan');
});

it.each([
  ['a document project', undefined, '/notes/before.png'],
  ['a quick edit', '/home/me/repo/docs/brief.md', '/home/me/repo/docs/before.png'],
])("shows an older version's own images in %s", async (_, source, imagePath) => {
  project.quickEditSource = source;
  const host = mount();
  await vi.waitFor(() => button(host, 'Version'));
  button(host, 'Version').click();

  await vi.waitFor(() =>
    expect(host.querySelector('img[alt="Before"]')?.getAttribute('src')).toBe(
      'data:image/png;base64,AAAA',
    ),
  );
  expect(invoke).toHaveBeenCalledWith(IPC.ReadImageFile, { filePath: imagePath });
});
