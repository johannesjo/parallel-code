import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal, For, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import type { VerificationRun } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import { clearProjectChatDecision, flagProjectChatDecision } from '../store/project-chat-decision';
import {
  checksFromUpdate,
  extraPrWatchId,
  forgetTaskPrsDetected,
  markTaskPrsDetected,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
} from '../store/pr-checks-state';
import type { Agent, Task } from '../store/types';
import { createProjectCatchUp } from '../store/project-catch-up';
import { ProjectCatchUp, ReviewOrder } from './ProjectCatchUp';
import type { ProjectMemory } from './MemoryPanel';
import { ProjectThreads } from './ProjectThreads';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn(), fireAndForget: vi.fn() }));

const chat = 'kanban-agent-web';
const [shown, show] = createSignal(true);
const [focused, focus] = createSignal(true);
const [marksOnly, setMarksOnly] = createSignal(false);
let dispose: () => void;
const noMemory = {
  current: () => null,
  view: { error: undefined },
  refetch: () => undefined,
} as unknown as ProjectMemory;

let host: HTMLDivElement;

/** Everything found to have changed, by where it stands, as the marks' tooltips have it. */
function Changes() {
  const { rows, updates } = createProjectCatchUp('web', focused);
  const threads = () =>
    rows().flatMap((read) => (read().ownChat || read().done ? [] : [read().task]));
  return (
    <Show when={updates().length}>
      <div class="changes">
        <For each={['Decisions', 'Failed', 'Ready for review', 'Landing', 'Working', 'Idle']}>
          {(group) => {
            const changed = () => updates().filter((row) => row.group === group);
            return (
              <Show when={changed().length}>
                <h4>{group}</h4>
                <Show when={group === 'Ready for review'}>
                  <ReviewOrder reviews={changed().map((row) => row.task)} threads={threads()} />
                </Show>
                <For each={changed()}>
                  {(row) => (
                    <div>
                      {row.ownChat ? 'Project chat' : row.task.name}
                      {row.detail && ` · ${row.detail}`}
                      {row.checks && <small> · {row.checks}</small>}
                    </div>
                  )}
                </For>
              </Show>
            );
          }}
        </For>
      </div>
    </Show>
  );
}

const recap = () => host.querySelector('.changes');
const text = () => recap()?.textContent ?? '';

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    name: id,
    projectId: 'web',
    branchName: id,
    baseBranch: 'main',
    worktreePath: '/repo/' + id,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    createdByTaskId: chat,
    ...extra,
  };
}

function agent(id: string): Agent {
  return {
    id,
    taskId: id,
    status: 'running',
    resumed: false,
    exitCode: null,
    signal: null,
    generation: 1,
    lastOutput: [],
    def: {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    chatState: { status: 'ready', items: [], requests: [] },
  };
}

const pass: VerificationRun = {
  status: 'passed',
  command: 'npm test',
  exitCode: 0,
  headSha: 'abc',
  dirty: false,
  startedAt: '2026-12-01T10:00:00Z',
  finishedAt: '2026-12-01T10:01:00Z',
  outputTail: 'private log',
};

beforeEach(() => {
  vi.mocked(invoke).mockReset().mockResolvedValue({ status: 'ok', impacts: [] });
  show(true);
  focus(true);
  setStore(
    produce((s) => {
      s.projects = [
        { id: 'web', name: 'Web', path: '/repo', color: '#000' },
        { id: 'other', name: 'Other', path: '/other', color: '#000' },
      ];
      s.libraryProjectId = 'web';
      s.tasks = {
        [chat]: task(chat, {
          agentIds: [chat],
          createdByTaskId: undefined,
          promptDraft: 'My draft',
        }),
        Docs: task('Docs', { createdByTaskId: undefined, handedToTaskId: chat }),
        Dates: task('Dates', { agentIds: ['Dates'], mainAgentView: 'chat' }),
        Cache: task('Cache'),
        Mine: task('Mine', { createdByTaskId: undefined }),
        Other: task('Other', { projectId: 'other' }),
      };
      s.agents = { [chat]: agent(chat), Dates: agent('Dates') };
      s.taskOrder = ['Docs', 'Dates', 'Cache', 'Mine', 'Other'];
      s.taskGitStatus = {};
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <Show when={shown()}>
        <Show when={marksOnly()} fallback={<Changes />}>
          <ProjectCatchUp projectId="web" focused={focused()} />
        </Show>
      </Show>
    ),
    host,
  );
});

afterEach(() => {
  dispose();
  host.remove();
  clearProjectChatDecision(chat);
  forgetTaskPrsDetected();
  removePrChecks('Cache');
  removePrChecks('Dates');
  removePrChecks('Docs');
  removePrChecks(extraPrWatchId('Docs', nestedUrl));
  setTaskExtraPrs('Docs', []);
  setStore('libraryProjectId', null);
  setStore('activeTaskId', null);
});

it('starts quietly, remembers live changes, and only recaps new results for this project once', () => {
  expect(recap()).toBeNull();
  setStore('tasks', 'Docs', 'needsReview', true);
  expect(recap()).toBeNull();
  show(false);
  setStore('tasks', ['Mine', 'Other', 'Cache'], 'needsReview', true);
  show(true);
  expect(text()).toContain('Cache');
  expect(text()).not.toMatch(/Docs|Other|Mine/);
  expect(store.projects[1].projectChatVisit).toBeUndefined();
  expect(invoke).not.toHaveBeenCalledWith(
    'get_merge_impact',
    expect.objectContaining({
      candidates: expect.arrayContaining([expect.objectContaining({ taskId: 'Other' })]),
    }),
  );
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

it('marks changed threads on their rows', () => {
  setMarksOnly(true);
  const threads = document.createElement('div');
  const close = render(
    () => <ProjectThreads project={store.projects[0]} memory={noMemory} />,
    threads,
  );
  const marked = () =>
    [...threads.querySelectorAll('.thread-item')].flatMap((li) =>
      li.querySelector('.thread-new') ? [li.querySelector('.thread-name')?.textContent] : [],
    );
  try {
    // Seen as it happens, so it is no news.
    setStore('tasks', 'Docs', 'needsReview', true);
    expect(marked()).toEqual([]);
    focus(false);
    setStore('tasks', 'Cache', { needsReview: true, verificationRun: pass });
    setStore('tasks', 'Dates', 'needsReview', true);
    focus(true);
    expect(marked()).toEqual(['Dates', 'Cache']);
    const mark = threads.querySelector('.thread-item:nth-child(3) .thread-new');
    expect(mark?.getAttribute('title')).toBe(
      'While you were away: npm test passed (commit unknown)',
    );
    // Opening a thread is reading its news; the other keeps its mark.
    setStore('projects', 0, 'projectChatThreadTaskId', 'Cache');
    setStore('projects', 0, 'projectChatThreadTaskId', undefined);
    expect(marked()).toEqual(['Dates']);
    // A look at another window is not reading it either, nor is leaving the project.
    focus(false);
    focus(true);
    expect(marked()).toEqual(['Dates']);
    focus(false);
    show(false);
    show(true);
    focus(true);
    expect(marked()).toEqual(['Dates']);
    // It moves on while the user is here, so what the mark was about is over.
    setStore('tasks', 'Dates', 'needsReview', false);
    expect(marked()).toEqual([]);
  } finally {
    close();
    setMarksOnly(false);
  }
});

it('separates questions, failures and review, and retires stale rows', () => {
  focus(false);
  setStore('tasks', 'Docs', { needsReview: true, verificationRun: pass });
  setStore('tasks', 'Cache', {
    needsReview: true,
    verificationRun: { ...pass, status: 'failed', exitCode: 1 },
  });
  setStore('agents', 'Dates', 'chatState', 'requests', [
    { kind: 'approval', id: 'ok', since: 1, text: 'Edit timezone?' },
  ]);
  flagProjectChatDecision(chat, { question: 'Ship today?' });
  expect(recap()).toBeNull();
  focus(true);
  expect(text()).toMatch(
    /Decisions.*Ship today\?.*Dates.*Edit timezone\?.*Failed.*Cache.*npm test failed.*Ready for review.*Docs.*npm test passed/,
  );
  // Only what ran: a check that did not is no news.
  expect(text()).not.toMatch(/not run|No app checks|not reported/);
  expect(JSON.stringify(store.projects[0].projectChatVisit)).not.toMatch(
    /Ship today|private log|Edit timezone/,
  );
  expect(store.tasks[chat].promptDraft).toBe('My draft');
  clearProjectChatDecision(chat);
  setStore('agents', 'Dates', 'chatState', 'requests', []);
  setStore('tasks', 'Docs', 'handedToTaskId', undefined);
  setStore('tasks', 'Cache', 'closingStatus', 'closing');
  expect(recap()).toBeNull();
});

it('names the checks that ran, not the ones that did not', () => {
  show(false);
  setStore('projects', 0, 'evidenceChecks', [
    { id: 'lint', name: 'Lint', command: 'npm run lint', kind: 'static', run: 'auto' },
  ]);
  setStore('tasks', 'Docs', {
    needsReview: true,
    prUrl: 'https://github.com/acme/docs/pull/1',
    verificationRun: pass,
  });
  show(true);
  expect(recap()?.querySelector('small')?.textContent).toBe(' · npm test passed (commit unknown)');
});

it('reads Markdown in a reply as plain text, across its line breaks', () => {
  show(false);
  setStore('agents', 'Dates', 'chatState', 'items', [
    {
      id: 'one',
      kind: 'assistant',
      text: '## Result\n\n- **Dates** now use `UTC`\n- See [the notes](https://x.test/n)',
    },
  ]);
  show(true);
  expect(text()).toContain('Dates · Result Dates now use UTC See the notes');
});

it('distinguishes an agent failure from a reply that asks a question and drops it on resume', () => {
  show(false);
  setStore('agents', 'Dates', 'chatState', 'error', 'API offline');
  show(true);
  expect(text()).toMatch(/Failed.*Dates.*API offline/);
  show(false);
  setStore('agents', 'Dates', 'chatState', {
    error: undefined,
    items: [{ id: 'one', kind: 'assistant', text: 'UTC or local?' }],
  });
  show(true);
  expect(text()).toMatch(/Decisions.*Dates.*UTC or local\?/);
  setStore('agents', 'Dates', 'chatState', 'status', 'working');
  expect(recap()).toBeNull();
});

it('says a check waiting for a slot is queued until it starts', () => {
  const running: VerificationRun = { ...pass, status: 'running', exitCode: null, finishedAt: null };
  show(false);
  setStore('tasks', 'Docs', {
    needsReview: true,
    verificationRun: { ...running, queued: true },
    evidence: {
      id: 'suite',
      assembling: true,
      scan: {
        headSha: 'a'.repeat(40),
        baseSha: 'b'.repeat(40),
        dirty: false,
        files: [],
        flags: [],
      },
      checks: [{ ...running, queued: true, checkId: 'unit', name: 'Unit', kind: 'unit' }],
      skipped: [],
    },
  });
  show(true);
  expect(text()).toMatch(/Unit queued/);
  expect(text()).toMatch(/npm test queued/);
  expect(text()).not.toContain('running');

  setStore('tasks', 'Docs', 'verificationRun', 'queued', undefined);
  setStore('tasks', 'Docs', 'evidence', 'checks', 0, 'queued', undefined);
  expect(text()).toMatch(/Unit running/);
  expect(text()).toMatch(/npm test running/);
  expect(text()).not.toContain('queued');
});

it('keeps a failed check visible as a restarting agent settles', () => {
  show(false);
  setStore('tasks', 'Dates', 'verificationRun', { ...pass, status: 'failed', exitCode: 1 });
  setStore('agents', 'Dates', 'chatState', 'status', 'starting');
  show(true);
  expect(text()).toContain('npm test failed');
  setStore('agents', 'Dates', 'chatState', 'status', 'ready');
  expect(text()).toMatch(/Failed.*Dates.*npm test failed/);
  setStore('agents', 'Dates', 'chatState', 'status', 'starting');
  setStore('agents', 'Dates', 'chatState', 'status', 'ready');
  expect(text()).toMatch(/Failed.*Dates.*npm test failed/);
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

it('keeps the actual choice at the end of a long paragraph', () => {
  show(false);
  setStore('agents', 'Dates', 'chatState', 'items', [
    {
      id: 'one',
      kind: 'assistant',
      text: 'I checked the timezones. '.repeat(16) + 'UTC or local?',
    },
  ]);
  show(true);
  expect(text()).toMatch(/Decisions.*Dates.*UTC or local\?/);
});

it('labels stale, skipped and agent-reported checks and shows verify only once', () => {
  show(false);
  setStore('taskGitStatus', 'Docs', {
    head_sha: 'def',
    refreshedAt: Date.now(),
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'Docs',
    base_branch: 'main',
  });
  setStore('tasks', 'Docs', {
    verificationRun: pass,
    evidence: {
      id: 'suite',
      assembling: false,
      scan: { headSha: 'abc', baseSha: 'base', dirty: false, files: [], flags: [] },
      checks: [{ ...pass, checkId: 'verify', name: 'Verify', kind: 'custom', reused: true }],
      skipped: [{ checkId: 'browser', name: 'Browser', kind: 'e2e', reason: 'on-demand' }],
    },
    verification: { checks: [{ name: 'Typecheck', command: 'tsc', result: 'blocked' }] },
  });
  show(true);
  expect(text().match(/npm test/g)).toHaveLength(1);
  expect(text()).toMatch(/passed \(outdated\).*Browser skipped.*Agent reported Typecheck blocked/);
  expect(text()).not.toContain('private log');
});

it('leaves out configured checks that never ran and keeps those that did', () => {
  show(false);
  setStore('projects', 0, {
    verifyCommand: 'npm test',
    evidenceChecks: [
      { id: 'lint', name: 'Lint', kind: 'custom', command: 'npm run lint', run: 'auto' },
      { id: 'e2e', name: 'Browser', kind: 'e2e', command: 'npm run e2e:new', run: 'auto' },
    ],
  });
  setStore('tasks', ['Docs', 'Cache'], 'needsReview', true);
  setStore('tasks', 'Cache', {
    verificationRun: { ...pass, status: 'failed', exitCode: 1 },
    evidence: {
      id: 'suite',
      assembling: false,
      scan: { headSha: 'abc', baseSha: 'base', dirty: false, files: [], flags: [] },
      checks: [{ ...pass, command: 'npm run e2e', checkId: 'e2e', name: 'Browser', kind: 'e2e' }],
      skipped: [],
    },
  });
  show(true);
  expect(text()).toMatch(/Failed.*Cache.*npm test failed.*Browser passed/);
  // Its command was edited since, so the pass above is not for what is configured now.
  expect(text()).toContain('Browser changed since its last run');
  // Nothing ran on Docs, so its row says nothing about checks.
  expect(text()).toMatch(/Ready for reviewDocs$/);
  expect(text()).not.toMatch(/not run|Lint/);
});

it('keeps every line of a command that waits for approval as written', () => {
  show(false);
  setStore('agents', 'Dates', 'chatState', 'requests', [
    { kind: 'approval', id: 'ok', since: 1, text: 'cat notes.md \\\n> out.txt' },
  ]);
  show(true);
  expect(text()).toContain('Approval requested · cat notes.md \\ > out.txt');
});

it.each([
  [
    'reply',
    '**Results**\n\n| Suite | Result |\n| --- | :---: |\n| Unit | passed |',
    'Dates · Results Suite · Result Unit · passed',
  ],
  [
    'question',
    'Compared both.\n\n| Zone | Risk |\n| --- | --- |\n| UTC | low |\nUse **UTC**?',
    'Dates · Zone · Risk UTC · low Use UTC?',
  ],
])('shows a table in a %s as readable text', (_kind, reply, expected) => {
  show(false);
  setStore('agents', 'Dates', 'chatState', 'items', [
    { id: 'one', kind: 'assistant', text: reply },
  ]);
  show(true);
  expect(text()).toContain(expected);
});

it('suggests a starting point for a conflict, qualifies uncertainty, and forgets obsolete links', async () => {
  vi.mocked(invoke).mockResolvedValue({
    status: 'ok',
    impacts: [
      { taskId: 'Cache', newConflicts: ['README.md'], uncommittedOverlap: [] },
      { taskId: 'Dates', newConflicts: [], uncommittedOverlap: [], unknown: 'no branch' },
    ],
  });
  show(false);
  setStore('tasks', 'Docs', 'needsReview', true);
  show(true);
  await vi.waitFor(() => expect(text()).toContain('README.md'));
  expect(text()).toMatch(/Review Docs first.*Cache.*conflict/);
  expect(text()).toContain('Some overlaps could not be checked');
  setStore('tasks', 'Cache', 'collapsed', true);
  expect(text()).not.toContain('Cache');
});

it('ignores a late overlap check after a review goes away', async () => {
  const pending = Promise.withResolvers<unknown>();
  vi.mocked(invoke).mockReturnValue(pending.promise);
  show(false);
  setStore('tasks', 'Docs', 'needsReview', true);
  show(true);
  expect(invoke).toHaveBeenCalledWith(
    'get_merge_impact',
    expect.objectContaining({ branchName: 'Docs' }),
  );
  setStore('tasks', 'Docs', 'needsReview', false);
  pending.resolve({
    status: 'ok',
    impacts: [{ taskId: 'Cache', newConflicts: [], uncommittedOverlap: ['file'] }],
  });
  await pending.promise;
  expect(recap()).toBeNull();
});

it('waits for the first Git read after restart and ignores a routine refresh', () => {
  setStore('taskGitStatus', 'Docs', {
    head_sha: 'abc',
    refreshedAt: Date.now(),
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'Docs',
    base_branch: 'main',
  });
  show(false);
  setStore(
    produce((s) => {
      delete s.taskGitStatus.Docs;
    }),
  );
  show(true);
  expect(recap()).toBeNull();
  setStore('taskGitStatus', 'Docs', {
    head_sha: 'def',
    refreshedAt: Date.now(),
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'Docs',
    base_branch: 'main',
  });
  expect(text()).toContain('Ready for review');
  expect(text()).toContain('New commits');
  const row = host.querySelector('.changes div');
  setStore('taskGitStatus', 'Docs', 'refreshing', true);
  expect(host.querySelector('.changes div')).toBe(row);
  setStore('taskGitStatus', 'Docs', 'refreshing', false);
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

it('keeps new checks distinct from already-seen results, even in the same lane', () => {
  setStore('tasks', 'Docs', { needsReview: true, verificationRun: { ...pass } });
  show(false);
  setStore('tasks', 'Docs', 'verificationRun', {
    ...pass,
    startedAt: '2026-12-01T10:02:00Z',
    finishedAt: '2026-12-01T10:03:00Z',
  });
  show(true);
  expect(text()).toContain('npm test passed');
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

it('does not re-announce a restored approval just because its session has a new timestamp', () => {
  const request = { kind: 'approval' as const, id: 'one', since: 1, text: 'Edit dates.ts?' };
  setStore('agents', 'Dates', 'chatState', 'requests', [request]);
  show(false);
  setStore('agents', 'Dates', 'chatState', 'requests', [{ ...request, since: 2, id: 'two' }]);
  show(true);
  expect(recap()).toBeNull();
  show(false);
  setStore('agents', 'Dates', 'chatState', 'requests', [{ ...request, text: 'Edit clock.ts?' }]);
  show(true);
  expect(text()).toContain('Edit clock.ts?');
});

const nestedUrl = 'https://github.com/acme/api/pull/42';
const docsStatus = {
  head_sha: 'abc',
  refreshedAt: Date.now(),
  has_committed_changes: true,
  has_uncommitted_changes: false,
  current_branch: 'Docs',
  base_branch: 'main',
};
const failedCi = checksFromUpdate({
  headSha: 'abc',
  headRefName: 'Docs',
  overall: 'failure',
  failing: 1,
});

it('waits for the in-flight Git refresh on return before comparing commits', () => {
  setStore('taskGitStatus', 'Docs', { ...docsStatus });
  show(false);
  setStore('taskGitStatus', 'Docs', 'refreshing', true);
  show(true);
  expect(recap()).toBeNull();
  setStore('taskGitStatus', 'Docs', { refreshing: false, head_sha: 'def' });
  expect(text()).toMatch(/Docs.*New commits/);
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

it('only supersedes a reported failure with a current pass of the same command', () => {
  setStore('taskGitStatus', 'Docs', { ...docsStatus });
  show(false);
  setStore('tasks', 'Docs', {
    verificationRun: { ...pass, command: 'npm run lint' },
    verification: { checks: [{ name: 'Tests', command: 'npm test', result: 'failed' }] },
  });
  show(true);
  expect(text()).toMatch(/Failed.*Docs.*Agent reported Tests failed/);
  show(false);
  setStore('tasks', 'Docs', 'verificationRun', { ...pass, headSha: 'old' });
  show(true);
  expect(text()).toMatch(/Failed.*Docs.*Agent reported Tests failed/);
  show(false);
  setStore('tasks', 'Docs', 'verificationRun', {
    ...pass,
    startedAt: '2026-12-01T10:02:00Z',
    finishedAt: '2026-12-01T10:03:00Z',
  });
  show(true);
  expect(text()).toMatch(/Ready for review.*Docs.*npm test passed/);
  expect(text()).not.toContain('Tests failed');
});

it('keeps failures reported after an app pass on the same commit', () => {
  setStore('taskGitStatus', 'Docs', { ...docsStatus });
  setStore('tasks', 'Docs', 'verificationRun', pass);
  show(false);
  setStore('tasks', 'Docs', 'completion', {
    id: 'later',
    completedAt: '2026-12-01T10:30:00Z',
    reviewRevision: 1,
    snapshotState: 'clean',
    sourceCommit: 'abc',
    result: {
      summary: 'A rerun failed',
      verification: { checks: [{ name: 'Tests', command: 'npm test', result: 'failed' }] },
    },
  });
  show(true);
  expect(text()).toMatch(/Failed.*Docs.*Agent reported Tests failed/);
});

it('does not announce a finished turn when checks change during ongoing work', () => {
  setStore('agents', 'Dates', 'chatState', 'status', 'working');
  show(false);
  setStore('tasks', 'Dates', 'verificationRun', pass);
  show(true);
  expect(text()).toMatch(/Working.*Dates.*npm test passed/);
  expect(text()).not.toContain('Turn finished');
});

it('recaps a finished turn under Landing while the checks of its pull request run', () => {
  setStore('tasks', 'Dates', 'prUrl', 'https://github.com/acme/dates/pull/7');
  setPrChecks('Dates', checksFromUpdate({ headSha: 'abc', overall: 'pending', pending: 2 }));
  setStore('agents', 'Dates', 'chatState', 'status', 'working');
  show(false);
  setStore('agents', 'Dates', 'chatState', 'status', 'ready');
  show(true);
  expect(text()).toMatch(/Landing.*Dates.*CI 2 pending/);
  show(false);
  setStore('agents', 'Dates', 'chatState', 'items', [
    { id: 'one', kind: 'assistant', text: 'Leap days are handled.' },
  ]);
  show(true);
  expect(text()).toMatch(/Landing.*Dates.*Leap days are handled\..*CI 2 pending/);
});

it('recaps that Babysit gave up on the reviews', () => {
  setStore('tasks', 'Dates', 'prUrl', 'https://github.com/acme/dates/pull/7');
  setPrChecks('Dates', checksFromUpdate({ headSha: 'abc', overall: 'success', passing: 2 }));
  show(false);
  const prFollowUp = { sentFeedback: ['c1'], rounds: 3, gaveUpHeads: 'abc' };
  setStore('tasks', 'Dates', 'prFollowUp', prFollowUp);
  show(true);
  expect(text()).toMatch(/Failed.*Dates.*Babysit stopped: reviewers still ask for changes/);
});

it('keeps a thread under Landing as its agent works with Babysit on', () => {
  setStore('agents', 'Dates', 'chatState', 'status', 'working');
  show(false);
  setStore('tasks', 'Dates', {
    prUrl: 'https://github.com/acme/dates/pull/7',
    prBabysit: { attempts: 1, lastSentSha: 'abc' },
    verificationRun: pass,
  });
  setPrChecks('Dates', { ...failedCi });
  show(true);
  expect(text()).toMatch(/Landing.*Dates.*CI 1 failed/);
  expect(text()).not.toContain('Turn finished');
  setStore('agents', 'Dates', 'chatState', 'status', 'ready');
  expect(text()).toMatch(/Landing.*Dates.*CI 1 failed/);
});

it('shows the first CI result for a known PR even if the watcher starts after the return', () => {
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  show(false);
  show(true);
  expect(recap()).toBeNull();
  setPrChecks('Docs', failedCi);
  expect(text()).toMatch(/Failed.*Docs.*CI 1 failed/);
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

it('waits for stale CI to refresh on refocus, without recapping later live updates', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  try {
    setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
    const success = checksFromUpdate({
      headSha: 'abc',
      overall: 'success',
      passing: 1,
      checkedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    setPrChecks('Docs', success);
    focus(false);
    focus(true);
    expect(recap()).toBeNull();
    setPrChecks('Docs', failedCi);
    expect(text()).toMatch(/Failed.*Docs.*CI 1 failed/);
    focus(false);
    now.mockReturnValue(Date.now() + 60_000);
    focus(true);
    expect(recap()).toBeNull();
    now.mockReturnValue(Date.now() + 60_000);
    setPrChecks('Docs', success);
    expect(recap()).toBeNull();
  } finally {
    now.mockRestore();
  }
});

it('does not count skipped and cancelled CI jobs as passes or failed tests', () => {
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  show(false);
  setPrChecks(
    'Docs',
    checksFromUpdate({
      overall: 'success',
      passing: 1,
      checks: [{ name: 'Browser', bucket: 'skipping' }],
    }),
  );
  show(true);
  expect(text()).toContain('CI 1 skipped');
  expect(text()).not.toContain('passed');
  show(false);
  setPrChecks(
    'Docs',
    checksFromUpdate({
      overall: 'failure',
      failing: 1,
      checks: [{ name: 'Build', bucket: 'cancel' }],
    }),
  );
  show(true);
  expect(text()).toContain('CI 1 cancelled (Build)');
  expect(text()).not.toContain('1 failed');
});

it('does not recap a PR created and checked while the chat is visible', () => {
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  setPrChecks('Docs', failedCi);
  expect(recap()).toBeNull();
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

const merged = { ...checksFromUpdate({ headSha: 'abc', overall: 'none' }), merged: true };

it.each(['none', 'success'] as const)('reports a PR merge once after CI reported %s', (overall) => {
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  setPrChecks(
    'Docs',
    checksFromUpdate({ headSha: 'abc', overall, passing: overall === 'success' ? 1 : 0 }),
  );
  show(false);
  setPrChecks('Docs', merged);
  show(true);
  expect(text()).toMatch(/Docs.*PR merged/);
  expect(text()).not.toContain('CI no results');
  show(false);
  show(true);
  expect(recap()).toBeNull();
});

it('leaves completed PRs out of review and overlap suggestions until there is new work', () => {
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  setStore('taskGitStatus', 'Docs', { ...docsStatus });
  markTaskPrsDetected('Docs');
  show(false);
  setPrChecks('Docs', merged);
  show(true);
  expect(text()).not.toContain('Ready for review');
  expect(invoke).not.toHaveBeenCalledWith('get_merge_impact', expect.anything());
  show(false);
  setStore('tasks', 'Cache', 'needsReview', true);
  show(true);
  expect(invoke).toHaveBeenCalledWith(
    'get_merge_impact',
    expect.objectContaining({
      branchName: 'Cache',
      candidates: [expect.objectContaining({ taskId: 'Dates' })],
    }),
  );
  show(false);
  setStore('taskGitStatus', 'Docs', 'head_sha', 'def');
  show(true);
  expect(text()).toMatch(/Ready for review.*Docs.*New commits/);
});

it('puts failed checks ahead of an earlier successful reply in the recap and Threads', () => {
  setStore('agents', 'Dates', 'chatState', 'items', [
    { kind: 'assistant', id: 'ok', text: 'All tests passed.' },
  ]);
  show(false);
  setStore('tasks', 'Dates', 'verificationRun', { ...pass, status: 'failed', exitCode: 1 });
  show(true);
  const threads = document.createElement('div');
  const close = render(
    () => <ProjectThreads project={store.projects[0]} memory={noMemory} />,
    threads,
  );
  try {
    const line = threads.querySelector('.threads-group[aria-label="Needs you"] .thread-line');
    expect(line?.textContent).toContain('npm test failed');
    expect(text()).toContain('npm test failed');
    expect(text()).not.toContain('All tests passed.');
  } finally {
    close();
  }
});

it('retains the last good Git and CI readings if they go away before leaving', () => {
  setStore('taskGitStatus', 'Docs', { ...docsStatus });
  setStore('tasks', 'Cache', 'prUrl', 'https://github.com/acme/cache/pull/2');
  setPrChecks('Cache', checksFromUpdate({ headSha: 'abc', overall: 'pending', pending: 1 }));
  setStore('taskGitStatus', 'Docs', 'stale', true);
  removePrChecks('Cache');
  show(false);
  setStore('taskGitStatus', 'Docs', { ...docsStatus, head_sha: 'def', stale: false });
  show(true);
  setPrChecks('Cache', failedCi);
  expect(text()).toContain('New commits');
  expect(text()).toMatch(/Failed.*Cache.*CI 1 failed/);
});

it('reports a different failing check even with identical totals and ignores reordering', () => {
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  const ci = (failing: string, passing: string) =>
    checksFromUpdate({
      ...failedCi,
      passing: 1,
      checks: [
        { name: failing, bucket: 'fail' },
        { name: passing, bucket: 'pass' },
      ],
    });
  setPrChecks('Docs', ci('Unit', 'Browser'));
  show(false);
  const next = ci('Browser', 'Unit');
  setPrChecks('Docs', next);
  show(true);
  expect(text()).toMatch(/Failed.*Docs.*CI 1 failed.*Browser/);
  show(false);
  setPrChecks('Docs', { ...next, checks: [...next.checks].reverse() });
  show(true);
  expect(recap()).toBeNull();
});

it('compares the first CI reading after restart and ignores a repeat poll', () => {
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  setPrChecks('Docs', checksFromUpdate({ headSha: 'abc', overall: 'pending', pending: 1 }));
  show(false);
  removePrChecks('Docs');
  show(true);
  expect(recap()).toBeNull();
  setPrChecks('Docs', failedCi);
  expect(text()).toMatch(/Failed.*Docs.*CI 1 failed/);
  show(false);
  removePrChecks('Docs');
  show(true);
  setPrChecks('Docs', { ...failedCi, checkedAt: '2026-12-01T10:03:00Z' });
  expect(recap()).toBeNull();
});

it('reports pending CI while GitHub is still creating its checks', () => {
  show(false);
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  setPrChecks('Docs', checksFromUpdate({ headSha: 'abc', overall: 'pending' }));
  show(true);
  expect(text()).toContain('CI pending');
});

it('keeps a changed row when Git first reports its commit, then reclassifies a late CI failure', () => {
  show(false);
  setStore('tasks', 'Docs', {
    verificationRun: pass,
    prUrl: 'https://github.com/acme/docs/pull/1',
  });
  show(true);
  expect(text()).toContain('npm test passed');
  setStore('taskGitStatus', 'Docs', docsStatus);
  expect(text()).toMatch(/Ready for review.*Docs/);
  setPrChecks('Docs', failedCi);
  expect(text()).toMatch(/Failed.*Docs.*CI 1 failed/);
  expect(text()).not.toContain('Ready for review');
});

it('counts failures in a nested repository independently of the parent commit', () => {
  setStore('taskGitStatus', 'Docs', docsStatus);
  show(false);
  setTaskExtraPrs('Docs', [{ url: nestedUrl, repo: 'api' }]);
  setPrChecks(extraPrWatchId('Docs', nestedUrl), { ...failedCi, headSha: 'nested' });
  show(true);
  expect(text()).toMatch(/Failed.*Docs.*CI 1 failed/);
  expect(text()).not.toMatch(/different commit|Ready for review/);
});

it('does not announce unchanged CI when two PR watchers reconnect separately', () => {
  const nested = extraPrWatchId('Docs', nestedUrl);
  setStore('tasks', 'Docs', 'prUrl', 'https://github.com/acme/docs/pull/1');
  setTaskExtraPrs('Docs', [{ url: nestedUrl, repo: 'api' }]);
  setPrChecks('Docs', failedCi);
  setPrChecks(nested, { ...failedCi, headSha: 'nested' });
  show(false);
  removePrChecks('Docs');
  removePrChecks(nested);
  show(true);
  setPrChecks(nested, { ...failedCi, headSha: 'nested' });
  expect(recap()).toBeNull();
  setPrChecks('Docs', failedCi);
  expect(recap()).toBeNull();
});
