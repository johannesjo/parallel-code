import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { CompareView } from './CompareView';
import type { DocumentCandidateRecord, DocumentRunRecord } from './types';
import { acceptDocumentCandidate } from './store';
import { IPC } from '../../electron/ipc/channels';

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(channel: string, args?: unknown) => Promise<unknown>>(),
}));
vi.mock('../lib/ipc', () => ({ invoke }));
// Keep the paragraph wrapper that DOMPurify preserves in Chromium and happy-dom drops.
// Callable too: the Markdown sanitizer makes an instance of its own.
vi.mock('dompurify', () => {
  const purify = { sanitize: (html: string) => html, addHook: () => {} };
  return { default: Object.assign(() => purify, purify) };
});
vi.mock('./store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./store')>()),
  acceptDocumentCandidate: vi.fn(async () => {}),
}));

const disposers: Array<() => void> = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

const SOURCE_DIFF =
  'diff --git a/spec.md b/spec.md\n--- a/spec.md\n+++ b/spec.md\n@@ -9 +9 @@\n-Ship in May.\n+Ship in July.\n';

function candidate(): DocumentCandidateRecord {
  return {
    id: 'c1',
    label: 'A',
    agentId: 'claude',
    agentName: 'Claude Code',
    isMain: true,
    branch: 'docws/c1',
    worktreePath: '/tmp/c1',
    status: 'done',
    commitSha: 'sha-c1',
    startedAt: new Date(0).toISOString(),
    outOfScopeHunks: 1,
    rationale: {
      summary: 'Clarify the goal.',
      changes: [],
      assumptions: [],
      questions: [],
      warnings: [],
    },
  };
}

/** A run scoped to `lines` (1-based, inclusive) of `base`. */
function mount(
  base: string | Promise<string>,
  proposal: string | Promise<string>,
  lines: [number, number],
): HTMLElement {
  const run: DocumentRunRecord = {
    version: 1,
    id: 'run-1',
    documentPath: 'spec.md',
    createdAt: new Date(0).toISOString(),
    instruction: 'Clarify the goal',
    scope: {
      path: 'spec.md',
      wholeDocument: false,
      startLine: lines[0],
      endLine: lines[1],
      quote: '',
    },
    baseSha: 'base-sha',
    status: 'finished',
    candidates: [candidate()],
  };
  invoke.mockImplementation(async (channel, args) => {
    if (channel === IPC.GetDocumentDiff) return SOURCE_DIFF;
    if (channel !== IPC.GetDocumentAtCommit) return '';
    return (args as { sha: string }).sha === run.baseSha ? base : proposal;
  });
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <CompareView run={run} />, host));
  const column = host.querySelector<HTMLElement>('[aria-label="Candidate A"]');
  if (!column) throw new Error('Candidate A did not render');
  return column;
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

it('leaves a change outside the selected passage out until the reader ticks it', async () => {
  const column = mount(
    '# Spec\n\n## Goal\n\nWe want faster sync.\n\n## Timeline\n\nShip in May.\n',
    '# Spec\n\n## Goal\n\nSync finishes within two seconds.\n\n## Timeline\n\nShip in July.\n',
    [3, 5],
  );
  await vi.waitFor(() =>
    expect(column.querySelectorAll('.docws-hunk-toggle input')).toHaveLength(2),
  );
  const [inside, outside] = column.querySelectorAll<HTMLInputElement>('.docws-hunk-toggle input');
  expect(inside.checked).toBe(true);
  expect(outside.checked).toBe(false);
  expect(outside.closest('label')?.textContent).toBe('Outside selected passage');
  expect(outside.closest('.doc-block')?.querySelector('del')?.textContent).toBe('May');
  expect(outside.closest('.doc-block')?.querySelector('ins')?.textContent).toBe('July');
  expect(outside.getAttribute('aria-label')).toContain('Outside selected passage');
  expect(column.textContent).toContain('1 change outside the selected passage starts unticked');

  await vi.waitFor(() => expect(button(column, 'Apply 1 change').disabled).toBe(false));
  button(column, 'Apply 1 change').click();
  await vi.waitFor(() =>
    expect(acceptDocumentCandidate).toHaveBeenCalledWith('run-1', 'c1', {
      content:
        '# Spec\n\n## Goal\n\nSync finishes within two seconds.\n\n## Timeline\n\nShip in May.\n',
      accepted: 1,
      total: 2,
    }),
  );
});

it('shows the source of a change that runs past the selection and asks before applying it', async () => {
  const column = mount(
    '# Spec\n\nIntro.\n\n## Goal\n\nWe want faster sync.\n\nShip in May.\n',
    '# Spec\n\nIntro, revised.\n\n## Goal\n\nSync finishes within two seconds.\n\nShip in July.\n',
    // The Goal section; the ship date right below it changed in the same change.
    [5, 7],
  );
  await vi.waitFor(() =>
    expect(column.querySelector('.docws-diff')?.textContent).toContain('Ship in July.'),
  );
  expect(column.textContent).toContain("can't be split");
  expect(column.querySelector('.docws-hunk-toggle')).toBeNull();
  button(column, 'Accept entire change').click();
  await vi.waitFor(() => expect(acceptDocumentCandidate).toHaveBeenCalledWith('run-1', 'c1'));
});

const GOAL_BASE = '# Spec\n\n## Goal\n\nWe want faster sync.\n\n## Timeline\n\nShip in May.\n';

function primaryButton(root: ParentNode): HTMLButtonElement {
  const found = root.querySelector<HTMLButtonElement>('.docws-btn-primary');
  if (!found) throw new Error('Missing the accept button');
  return found;
}

const GOAL_PROPOSAL = GOAL_BASE.replace('We want faster sync.', 'Sync within two seconds.').replace(
  'May',
  'July',
);

/** A document text the test hands over when it chooses. */
function later(): { text: Promise<string>; deliver: (text: string) => void } {
  let deliver: (text: string) => void = () => {};
  const text = new Promise<string>((resolve) => {
    deliver = resolve;
  });
  return { text, deliver };
}

it('sorts a flagged proposal only once it has loaded', async () => {
  const proposal = later();
  const column = mount(GOAL_BASE, proposal.text, [3, 5]);
  await vi.waitFor(() => expect(document.body.textContent).toContain('We want faster sync.'));
  // Still loading: nothing reads as straddling the passage, nothing can be applied.
  expect(column.textContent).not.toContain("can't be split");
  expect(column.textContent).not.toContain('Accept entire change');
  expect(primaryButton(column).disabled).toBe(true);

  proposal.deliver(GOAL_PROPOSAL);
  await vi.waitFor(() => expect(button(column, 'Apply 1 change').disabled).toBe(false));
  expect(column.textContent).not.toContain("can't be split");
});

it('sorts a flagged proposal only once the original has loaded too', async () => {
  const base = later();
  const column = mount(base.text, GOAL_PROPOSAL, [3, 5]);
  await vi.waitFor(() => expect(column.textContent).toContain('Sync within two seconds.'));
  expect(primaryButton(column).disabled).toBe(true);

  base.deliver(GOAL_BASE);
  await vi.waitFor(() => expect(button(column, 'Apply 1 change').disabled).toBe(false));
});

it('asks before applying a proposal that only changed text outside the passage', async () => {
  const column = mount(GOAL_BASE, GOAL_BASE.replace('Ship in May.', 'Ship in July.'), [3, 5]);
  await vi.waitFor(() =>
    expect(column.textContent).toContain(
      "Changes outside the selected passage can't be left out here.",
    ),
  );
  expect(column.querySelector('.docws-hunk-toggle')).toBeNull();
  await vi.waitFor(() => expect(button(column, 'Accept entire change').disabled).toBe(false));
});

it('asks before applying a page whose changes cannot be picked one by one', async () => {
  const page = (goal: string, date: string) =>
    `<!doctype html><html><head><style>p{margin:0}</style></head><body>\n<h1>Spec</h1>\n<h2>Goal</h2>\n<p>${goal}</p>\n<h2>Timeline</h2>\n<p>${date}</p>\n</body></html>\n`;
  const column = mount(
    page('We want faster sync.', 'Ship in May.'),
    page('Sync within two seconds.', 'Ship in July.'),
    [3, 4],
  );
  await vi.waitFor(() => expect(column.textContent).toContain('the entire change'));
  expect(column.querySelector('.docws-hunk-toggle')).toBeNull();
  await vi.waitFor(() => expect(button(column, 'Accept entire change').disabled).toBe(false));
});
