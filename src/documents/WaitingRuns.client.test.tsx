import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import type { DocumentRunRecord } from './types';
import { WaitingRuns } from './WaitingRuns';
import { closeDocumentCompare } from './store';
import { cancelDocumentRun, openDocumentCompare, rejectDocumentRun } from './store';
import { openCandidateOutput } from './workspace-ui';

const { state, awaiting } = vi.hoisted(() => ({
  awaiting: vi.fn<() => DocumentRunRecord[]>(() => []),
  state: {
    runs: {} as Record<string, DocumentRunRecord>,
    runOrder: [] as string[],
    logs: {} as Record<string, string[]>,
  },
}));
vi.mock('./store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./store')>()),
  documentStore: state,
  runsAwaitingReview: awaiting,
  openDocumentCompare: vi.fn(),
  rejectDocumentRun: vi.fn(async () => {}),
  cancelDocumentRun: vi.fn(async () => {}),
}));
vi.mock('./workspace-ui', () => ({ openCandidateOutput: vi.fn() }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.clearAllMocks();
  awaiting.mockReturnValue([]);
  state.runs = {};
  state.runOrder = [];
  state.logs = {};
});

function run(status: DocumentRunRecord['status'], proposals = 1): DocumentRunRecord {
  return {
    version: 1,
    id: 'run-1',
    documentPath: 'doc.md',
    createdAt: new Date(0).toISOString(),
    instruction: 'Improve the introduction',
    baseSha: 'abc123',
    scope: { path: 'doc.md', wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
    status,
    candidates: Array.from({ length: Math.max(proposals, 1) }, (_, i) => ({
      id: `c${i}`,
      label: String.fromCharCode(66 + i),
      agentId: 'codex',
      agentName: 'Codex',
      isMain: false,
      status: proposals > 0 ? ('done' as const) : ('running' as const),
      commitSha: proposals > 0 ? `sha-${i}` : null,
      branch: 'proposal',
      worktreePath: '/tmp/proposal',
      startedAt: new Date(0).toISOString(),
    })),
  };
}

function mount(runs: DocumentRunRecord[], waiting: DocumentRunRecord[] = []) {
  state.runs = Object.fromEntries(runs.map((r) => [r.id, r]));
  state.runOrder = runs.map((r) => r.id);
  awaiting.mockReturnValue(waiting);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <WaitingRuns />, host);
  return host;
}

function textButton(root: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(label),
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function dialog(): Element {
  const found = document.querySelector('[role="dialog"]');
  if (!found) throw new Error('No dialog is open');
  return found;
}

it('renders nothing when no run waits or works', () => {
  const host = mount([]);
  expect(host.textContent).toBe('');
});

it('lists a finished run for a decision and opens its review', () => {
  const finished = run('finished');
  const host = mount([finished], [finished]);
  expect(host.textContent).toContain('Waiting for you');
  expect(host.textContent).toContain('Improve the introduction');
  textButton(host, 'Review').click();
  expect(openDocumentCompare).toHaveBeenCalledWith('run-1');
});

it('offers to compare when several proposals are ready', () => {
  const finished = run('finished', 2);
  const host = mount([finished], [finished]);
  expect(textButton(host, 'Compare 2')).toBeTruthy();
});

it('asks before throwing a proposal away, and rejects only once confirmed', async () => {
  const finished = run('finished');
  const host = mount([finished], [finished]);
  textButton(host, 'Reject').click();

  expect(dialog().textContent).toContain('Reject this proposal?');
  textButton(dialog(), 'Cancel').click();
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(rejectDocumentRun).not.toHaveBeenCalled();

  textButton(host, 'Reject').click();
  textButton(dialog(), 'Reject').click();
  await vi.waitFor(() => expect(rejectDocumentRun).toHaveBeenCalledWith('run-1'));
});

it('shows a running run with its progress, a Cancel and its output', () => {
  const running = run('running', 0);
  state.logs['run-1/c0'] = ['reading', 'rewriting the intro'];
  const host = mount([running]);
  expect(host.textContent).toContain('Improve the introduction');
  expect(host.textContent).toContain('working…');
  expect(host.textContent).toContain('rewriting the intro');

  textButton(host, 'Cancel').click();
  expect(cancelDocumentRun).toHaveBeenCalledWith('run-1');
  host.querySelector<HTMLButtonElement>('[aria-label="View output for proposal B"]')?.click();
  expect(openCandidateOutput).toHaveBeenCalledWith({ runId: 'run-1', candidateId: 'c0' });
});

it('keeps a run without proposals, with why each agent stopped, until dismissed', async () => {
  const base = run('finished');
  const failed: DocumentRunRecord = {
    ...base,
    candidates: [
      { ...base.candidates[0], status: 'failed', commitSha: null, error: 'Codex is not logged in' },
      { ...base.candidates[0], id: 'c1', label: 'C', status: 'done', commitSha: null },
    ],
  };
  const host = mount([failed]);
  expect(host.textContent).toContain('Improve the introduction');
  expect(host.textContent).toContain('failed');
  expect(host.textContent).toContain('Codex is not logged in');
  expect(host.textContent).toContain('no changes');

  const dismiss = textButton(host, 'Dismiss');
  // Nothing is lost by dismissing, so the button stays as quiet as Cancel.
  expect(dismiss.classList.contains('docws-btn-danger')).toBe(false);
  dismiss.click();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await vi.waitFor(() => expect(rejectDocumentRun).toHaveBeenCalledWith('run-1'));
});

it('does not list runs that were accepted or rejected', () => {
  const host = mount([run('accepted'), { ...run('rejected'), id: 'run-2' }]);
  expect(host.textContent).toBe('');
});

it('clears a selected candidate when opening a different run or closing comparison', async () => {
  const actual = await vi.importActual<typeof import('./store')>('./store');
  actual.openDocumentCompare('run-1', 'c2');
  expect(actual.documentStore.compareCandidateId).toBe('c2');
  actual.openDocumentCompare('run-2');
  expect(actual.documentStore.compareCandidateId).toBeNull();
  actual.openDocumentCompare('run-1', 'c2');
  closeDocumentCompare();
  expect(actual.documentStore.compareCandidateId).toBeNull();
});
