import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { BrowserWindow } from 'electron';
import {
  acceptDocumentCandidate,
  commitPendingEdits,
  dispatchDocumentRun,
  revertDocumentCommit,
  getDocumentAtCommit,
  getDocumentDiff,
  getDocumentCommitFiles,
  getDocumentHistory,
  listDocumentRuns,
  readDocumentSnapshot,
  rejectDocumentRun,
  stopAllDocumentRuns,
} from './runs.js';
import { withRepoLock } from '../ipc/repo-lock.js';
import { getOwnedProcessRoots } from '../ipc/process-owners.js';
import { forgetSandboxedWorktree, markSandboxedCheckout } from '../ipc/sandboxed-worktrees.js';
import { inspectDocumentFolder } from './setup.js';
import type { DocumentRunEvent, DocumentRunRecord } from './types.js';

/**
 * Exercises the whole proposal lifecycle against a real temporary repository
 * with a fake "claude" script standing in for the CLI: it rewrites the scoped
 * passage, touches a file outside scope, and prints a stream-json result.
 */

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

const DOC = [
  '# Spec',
  '',
  'Intro paragraph.',
  '',
  '## Goals',
  '',
  'Old goals text.',
  '',
  '## Later',
  '',
  'Untouched.',
  '',
].join('\n');

let root: string;
let fakeAgentDir: string;
let fakeAgent: string;
const events: DocumentRunEvent[] = [];
const win = {
  isDestroyed: () => false,
  webContents: { send: (_ch: string, payload: DocumentRunEvent) => events.push(payload) },
} as unknown as BrowserWindow;

function waitForRunFinish(runId: string): Promise<DocumentRunRecord> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const done = events.find(
        (e): e is Extract<DocumentRunEvent, { type: 'run' }> =>
          e.type === 'run' && e.run.id === runId && e.run.status !== 'running',
      );
      if (done) return resolve(done.run);
      if (Date.now() - started > 20_000) return reject(new Error('run did not finish'));
      setTimeout(tick, 50);
    };
    tick();
  });
}

// The busiest tests drive several runs end to end through real git (120-140
// git processes each). Idle they take ~0.5s, but under full CPU load they took
// up to 5s, so they get more than vitest's 5s default.
const GIT_HEAVY_TIMEOUT_MS = 15_000;

/**
 * A shell line that holds a fake agent until the test calls `open()`, so a
 * candidate runs exactly as long as the test needs rather than for a fixed
 * sleep. Bounded at about 20s so an abandoned gate cannot loop forever.
 */
function createGate(dir: string): { wait: string; open: () => void } {
  const file = path.join(dir, `gate-${Math.random().toString(36).slice(2)}`);
  return {
    wait: `i=0; while [ ! -e '${file}' ] && [ $i -lt 400 ]; do sleep 0.05; i=$((i+1)); done`,
    open: () => fs.writeFileSync(file, ''),
  };
}

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = 'Test';
  process.env.GIT_AUTHOR_EMAIL = 'test@example.com';
  process.env.GIT_COMMITTER_NAME = 'Test';
  process.env.GIT_COMMITTER_EMAIL = 'test@example.com';
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-'));
  git(root, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'docs'));
  fs.writeFileSync(path.join(root, 'docs', 'spec.md'), DOC);
  fs.writeFileSync(path.join(root, 'README.md'), '# Readme\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'initial');

  // The fake CLI lives outside the repo so it never shows up as a change.
  fakeAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-bin-'));
  fakeAgent = path.join(fakeAgentDir, 'fake-claude.sh');
  fs.writeFileSync(
    fakeAgent,
    [
      '#!/bin/sh',
      'sed -i.bak "s/Old goals text./New goals text, sharper./" docs/spec.md && rm -f docs/spec.md.bak',
      'echo "stray" > STRAY.txt && git add STRAY.txt',
      'echo "scratch" > notes.tmp',
      'printf \'%s\\n\' \'{"type":"system","subtype":"init","session_id":"sess-1"}\'',
      'printf \'%s\\n\' \'{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"docs/spec.md"}}]}}\'',
      'printf \'%s\\n\' \'{"type":"result","subtype":"success","session_id":"sess-1","result":"Done.\\n```json\\n{\\"summary\\":\\"Sharpened the goals\\",\\"changes\\":[\\"rewrote goals\\"],\\"questions\\":[\\"ok?\\"]}\\n```"}\'',
    ].join('\n') + '\n',
    { mode: 0o755 },
  );
});

// A test that timed out leaves its candidates running; they would hold the
// shared repository's main worktree and write into removed directories.
afterEach(() => stopAllDocumentRuns());

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(fakeAgentDir, { recursive: true, force: true });
});

describe('document workspace lifecycle', () => {
  it(
    'combines concurrent independent revisions and rejects an overlapping revision without losing work',
    { timeout: GIT_HEAVY_TIMEOUT_MS },
    async () => {
      const parallelRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-parallel-'));
      const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-parallel-bin-'));
      const gate = createGate(binDir);
      try {
        git(parallelRoot, 'init', '-q', '-b', 'main');
        fs.writeFileSync(path.join(parallelRoot, 'spec.md'), DOC);
        git(parallelRoot, 'add', '.');
        git(parallelRoot, 'commit', '-q', '-m', 'initial');
        const revisions: [string, string][] = [
          ['Intro paragraph.', 'Sharper introduction.'],
          ['Old goals text.', 'Clearer goals.'],
          ['Old goals text.', 'Incompatible goals.'],
        ];
        const commands = revisions.map(([before, after], index) => {
          const command = path.join(binDir, `agent-${index}.sh`);
          fs.writeFileSync(
            command,
            [
              '#!/bin/sh',
              // Keep candidates alive while the other runs are prepared.
              gate.wait,
              `sed -i.bak 's/${before}/${after}/' spec.md`,
              'rm spec.md.bak',
              `printf '%s\\n' '{"type":"result","subtype":"success","result":"Revised the passage."}'`,
            ].join('\n'),
            { mode: 0o755 },
          );
          return command;
        });
        const runs = await Promise.all(
          commands.map((command) =>
            dispatchDocumentRun(win, {
              projectRoot: parallelRoot,
              documentPath: 'spec.md',
              instruction: 'Revise the passage.',
              scope: { wholeDocument: true },
              candidates: [
                {
                  id: 'candidate',
                  label: 'A',
                  agentId: 'claude-code',
                  agentName: 'Test agent',
                  command,
                  isMain: false,
                },
              ],
            }),
          ),
        );
        expect(new Set(runs.map((run) => run.baseSha)).size).toBe(1);
        expect(new Set(runs.map((run) => run.candidates[0].worktreePath)).size).toBe(3);
        gate.open();
        await Promise.all(runs.map((run) => waitForRunFinish(run.id)));
        expect(fs.readFileSync(path.join(parallelRoot, 'spec.md'), 'utf8')).toBe(DOC);

        await Promise.all(
          runs.slice(0, 2).map((run) => acceptDocumentCandidate(parallelRoot, run.id, 'candidate')),
        );
        const combined = DOC.replace(...revisions[0]).replace(...revisions[1]);
        expect(fs.readFileSync(path.join(parallelRoot, 'spec.md'), 'utf8')).toBe(combined);

        await expect(
          acceptDocumentCandidate(parallelRoot, runs[2].id, 'candidate'),
        ).rejects.toThrow(/no longer applies/);
        expect(fs.readFileSync(path.join(parallelRoot, 'spec.md'), 'utf8')).toBe(combined);
        expect(git(parallelRoot, 'diff', '--name-only', '--diff-filter=U').trim()).toBe('');
        expect(listDocumentRuns(parallelRoot).find((run) => run.id === runs[2].id)?.status).toBe(
          'stale',
        );
      } finally {
        fs.rmSync(parallelRoot, { recursive: true, force: true });
        fs.rmSync(binDir, { recursive: true, force: true });
      }
    },
  );

  it('accepts a proposal over a moved base while the user has a new file staged', async () => {
    const stagedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-staged-'));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-staged-bin-'));
    try {
      git(stagedRoot, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(stagedRoot, 'spec.md'), DOC);
      git(stagedRoot, 'add', '.');
      git(stagedRoot, 'commit', '-q', '-m', 'initial');
      const command = path.join(binDir, 'agent.sh');
      fs.writeFileSync(
        command,
        [
          '#!/bin/sh',
          "sed -i.bak 's/Old goals text./Clearer goals./' spec.md",
          'rm spec.md.bak',
          `printf '%s\\n' '{"type":"result","subtype":"success","result":"Revised the goals."}'`,
        ].join('\n'),
        { mode: 0o755 },
      );
      const run = await dispatchDocumentRun(win, {
        projectRoot: stagedRoot,
        documentPath: 'spec.md',
        instruction: 'Sharpen the goals.',
        scope: { wholeDocument: true },
        candidates: [
          {
            id: 'c1',
            label: 'A',
            agentId: 'claude-code',
            agentName: 'Test agent',
            command,
            isMain: false,
          },
        ],
      });
      await waitForRunFinish(run.id);
      // Meanwhile the base moves on, and the user stages a new file of their
      // own, which the app's commits leave out.
      fs.writeFileSync(path.join(stagedRoot, 'other.md'), 'other\n');
      git(stagedRoot, 'add', 'other.md');
      git(stagedRoot, 'commit', '-q', '-m', 'unrelated');
      fs.writeFileSync(path.join(stagedRoot, 'draft.md'), 'draft\n');
      git(stagedRoot, 'add', 'draft.md');

      await acceptDocumentCandidate(stagedRoot, run.id, 'c1');

      expect(fs.readFileSync(path.join(stagedRoot, 'spec.md'), 'utf8')).toBe(
        DOC.replace('Old goals text.', 'Clearer goals.'),
      );
      expect(git(stagedRoot, 'show', '--name-only', '--format=', 'HEAD')).not.toContain('draft.md');
      expect(git(stagedRoot, 'status', '--porcelain').trim()).toBe('A  draft.md');
      expect(listDocumentRuns(stagedRoot).find((r) => r.id === run.id)?.status).toBe('accepted');
    } finally {
      fs.rmSync(stagedRoot, { recursive: true, force: true });
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  it('keeps a finished proposal running until a merge lets it be stored', async () => {
    const heldRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-held-'));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-held-bin-'));
    let endMerge = () => {};
    try {
      git(heldRoot, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(heldRoot, 'spec.md'), DOC);
      git(heldRoot, 'add', '.');
      git(heldRoot, 'commit', '-q', '-m', 'initial');
      const gate = createGate(binDir);
      const command = path.join(binDir, 'agent.sh');
      fs.writeFileSync(
        command,
        ['#!/bin/sh', gate.wait, "echo 'More.' >> spec.md"].join('\n') + '\n',
        { mode: 0o755 },
      );
      const run = await dispatchDocumentRun(win, {
        projectRoot: heldRoot,
        documentPath: 'spec.md',
        instruction: 'Add more.',
        scope: { wholeDocument: true },
        candidates: [
          {
            id: 'c1',
            label: 'A',
            agentId: 'claude-code',
            agentName: 'Test agent',
            command,
            isMain: false,
          },
        ],
      });
      const { branch } = run.candidates[0];
      const listed = () => listDocumentRuns(heldRoot).find((r) => r.id === run.id);
      const merging = new Promise<void>((resolve) => (endMerge = resolve));
      const merge = withRepoLock(heldRoot, () => merging);

      gate.open();
      await expect
        .poll(() => git(heldRoot, 'rev-parse', branch).trim(), { timeout: 8_000 })
        .not.toBe(run.baseSha);
      // The proposal is committed. A moment later, all it waits for is to be stored.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(listed()).toMatchObject({ status: 'running', candidates: [{ status: 'running' }] });

      endMerge();
      await merge;
      await waitForRunFinish(run.id);
      expect(listed()).toMatchObject({
        status: 'finished',
        candidates: [{ status: 'done', commitSha: git(heldRoot, 'rev-parse', branch).trim() }],
      });
    } finally {
      endMerge();
      fs.rmSync(heldRoot, { recursive: true, force: true });
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  it('commits a proposal for a document whose name has accents', async () => {
    const accentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-accent-'));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-accent-bin-'));
    try {
      git(accentRoot, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(accentRoot, 'Größe.md'), DOC);
      git(accentRoot, 'add', '.');
      git(accentRoot, 'commit', '-q', '-m', 'initial');
      const command = path.join(binDir, 'agent.sh');
      fs.writeFileSync(
        command,
        [
          '#!/bin/sh',
          "sed -i.bak 's/Old goals text./Clearer goals./' Größe.md",
          'rm Größe.md.bak',
          `printf '%s\\n' '{"type":"result","subtype":"success","result":"Revised the passage."}'`,
        ].join('\n'),
        { mode: 0o755 },
      );
      const run = await dispatchDocumentRun(win, {
        projectRoot: accentRoot,
        documentPath: 'Größe.md',
        instruction: 'Revise the passage.',
        scope: { wholeDocument: true },
        candidates: [
          {
            id: 'candidate',
            label: 'A',
            agentId: 'claude-code',
            agentName: 'Test agent',
            command,
            isMain: false,
          },
        ],
      });

      const candidate = (await waitForRunFinish(run.id)).candidates[0];

      expect(candidate.error).toBeUndefined();
      expect(candidate.status).toBe('done');
      expect(candidate.commitSha).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      fs.rmSync(accentRoot, { recursive: true, force: true });
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  it("counts a run's agents toward the run in the Resources panel until they exit", async () => {
    const ownRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-own-'));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-own-bin-'));
    try {
      git(ownRoot, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(ownRoot, 'spec.md'), DOC);
      git(ownRoot, 'add', '.');
      git(ownRoot, 'commit', '-q', '-m', 'initial');
      const command = path.join(binDir, 'agent.sh');
      fs.writeFileSync(command, '#!/bin/sh\nsleep 0.5\n', { mode: 0o755 });
      const run = await dispatchDocumentRun(win, {
        projectRoot: ownRoot,
        documentPath: 'spec.md',
        instruction: 'Sharpen the goals.',
        scope: { wholeDocument: true },
        candidates: [
          {
            id: 'c1',
            label: 'A',
            agentId: 'claude-code',
            agentName: 'Test agent',
            command,
            isMain: false,
          },
        ],
      });
      await vi.waitFor(() =>
        expect(getOwnedProcessRoots().map((root) => root.owner)).toEqual([
          { kind: 'document-run', runId: run.id, documentPath: 'spec.md' },
        ]),
      );
      await waitForRunFinish(run.id);
      expect(getOwnedProcessRoots()).toEqual([]);
    } finally {
      fs.rmSync(ownRoot, { recursive: true, force: true });
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  describe('a Codex candidate with a reasoning level', () => {
    /**
     * A project with a stand-in that prints `help`, or edits the document and prints `output`.
     * It notes each call, up to its prompt.
     */
    function codexProject(help: string, output = '') {
      const codexRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-codex-'));
      const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-codex-bin-'));
      const calls = path.join(binDir, 'calls');
      onTestFinished(() => {
        fs.rmSync(codexRoot, { recursive: true, force: true });
        fs.rmSync(binDir, { recursive: true, force: true });
      });
      git(codexRoot, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(codexRoot, 'spec.md'), DOC);
      git(codexRoot, 'add', '.');
      git(codexRoot, 'commit', '-q', '-m', 'initial');
      const command = path.join(binDir, 'codex');
      fs.writeFileSync(
        command,
        [
          '#!/bin/sh',
          `printf '%s' "$*" | head -n 1 >> '${calls}'`,
          `echo >> '${calls}'`,
          `[ "$2" = --help ] && { echo '${help}'; exit; }`,
          "sed -i.bak 's/Old goals text./Clearer goals./' spec.md",
          'rm spec.md.bak',
          `echo '${output}'`,
        ].join('\n'),
        { mode: 0o755 },
      );
      return {
        codexRoot,
        calls: () => fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean),
        run: async (refinement?: { runId: string; candidateId: string }) => {
          const run = await dispatchDocumentRun(win, {
            projectRoot: codexRoot,
            documentPath: 'spec.md',
            instruction: 'Sharpen the goals.',
            scope: { wholeDocument: true },
            refinement,
            candidates: [
              {
                id: 'c1',
                label: 'A',
                agentId: 'codex',
                agentName: 'Test agent',
                command,
                isMain: false,
                effort: 'high',
              },
            ],
          });
          return waitForRunFinish(run.id);
        },
      };
    }

    it.each([
      ['the flag', '      --web-search <MODE>\n      --effort <LEVEL>', '--effort high'],
      ['a config override without the flag', '', '-c model_reasoning_effort="high"'],
    ])('gets it by %s', async (_, help, expected) => {
      const project = codexProject(help);
      expect((await project.run()).candidates[0].status).toBe('done');
      expect(project.calls()).toEqual([
        'exec --help',
        expect.stringContaining(`--skip-git-repo-check ${expected} `),
      ]);
    });

    it('has no error once Codex got over a dropped connection', async () => {
      const reconnected = [
        '{"type":"error","message":"Reconnecting... 1/5"}',
        '{"type":"turn.completed"}',
      ];
      const project = codexProject('', reconnected.join('\n'));
      const [candidate] = (await project.run()).candidates;
      expect(candidate.status).toBe('done');
      expect(candidate.error).toBeUndefined();
    });

    it('is refused without running Codex once a Docker agent writes the project', async () => {
      const project = codexProject('');
      const { id } = await project.run();
      const before = project.calls();
      markSandboxedCheckout(project.codexRoot);
      onTestFinished(() => forgetSandboxedWorktree(project.codexRoot));
      const refined = await project.run({ runId: id, candidateId: 'c1' });
      expect(refined.candidates[0].error).toContain('Choose Claude Code for this.');
      expect(project.calls()).toEqual(before);
    });
  });

  it('keeps the edit of an agent that crashed, but not as a finished proposal', async () => {
    const crashRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-crash-'));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-crash-bin-'));
    try {
      git(crashRoot, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(crashRoot, 'spec.md'), DOC);
      git(crashRoot, 'add', '.');
      git(crashRoot, 'commit', '-q', '-m', 'initial');
      const command = path.join(binDir, 'agent.sh');
      // Half an edit, then a crash: no result line, and a failing exit code.
      fs.writeFileSync(
        command,
        [
          '#!/bin/sh',
          "sed -i.bak 's/Old goals text./Clearer go/' spec.md",
          'rm spec.md.bak',
          'exit 3',
        ].join('\n'),
        { mode: 0o755 },
      );
      const run = await dispatchDocumentRun(win, {
        projectRoot: crashRoot,
        documentPath: 'spec.md',
        instruction: 'Sharpen the goals.',
        scope: { wholeDocument: true },
        candidates: [
          {
            id: 'c1',
            label: 'A',
            agentId: 'claude-code',
            agentName: 'Test agent',
            command,
            isMain: false,
          },
        ],
      });
      const candidate = (await waitForRunFinish(run.id)).candidates[0];

      expect(candidate.status).toBe('done');
      expect(candidate.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(candidate.error).toMatch(/exited with code 3.*may be incomplete/);
    } finally {
      fs.rmSync(crashRoot, { recursive: true, force: true });
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  it('refuses a document worktree path that links back into the checkout', async () => {
    const linkedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-link-'));
    try {
      git(linkedRoot, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(linkedRoot, 'spec.md'), DOC);
      // Committed in the document worktree's place, aimed at the checkout itself.
      fs.mkdirSync(path.join(linkedRoot, '.worktrees'));
      fs.symlinkSync('..', path.join(linkedRoot, '.worktrees', 'parallel-doc-main'));
      git(linkedRoot, 'add', '-f', '.');
      git(linkedRoot, 'commit', '-q', '-m', 'initial');
      fs.writeFileSync(path.join(linkedRoot, 'unsaved.txt'), 'precious\n');

      await expect(
        dispatchDocumentRun(win, {
          projectRoot: linkedRoot,
          documentPath: 'spec.md',
          instruction: 'Revise the passage.',
          scope: { wholeDocument: true },
          candidates: [
            {
              id: 'main',
              label: 'A',
              agentId: 'claude-code',
              agentName: 'Fake Claude',
              command: fakeAgent,
              isMain: true,
            },
          ],
        }),
      ).rejects.toThrow("is not this repository's document worktree");
      expect(fs.readFileSync(path.join(linkedRoot, 'unsaved.txt'), 'utf8')).toBe('precious\n');
    } finally {
      fs.rmSync(linkedRoot, { recursive: true, force: true });
    }
  });

  it('lists the markdown a ready repository offers', async () => {
    expect(await inspectDocumentFolder(root)).toMatchObject({
      isRepo: true,
      hasCommits: true,
      files: [
        { path: 'README.md', committed: true },
        { path: 'docs/spec.md', committed: true },
      ],
    });
  });

  it('diffs the root commit against the empty tree', async () => {
    const rootSha = git(root, 'rev-list', '--max-parents=0', 'HEAD').trim();
    const diff = await getDocumentDiff(root, `${rootSha}^`, rootSha, 'docs/spec.md');
    expect(diff).toContain('+# Spec');
  });

  it('reads a snapshot', async () => {
    const snap = await readDocumentSnapshot(root, 'docs/spec.md');
    expect(snap.content).toBe(DOC);
    expect(snap.branch).toBe('main');
    expect(snap.dirty).toBe(false);
    expect(snap.headSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('commits pending edits, runs a candidate in a worktree, strips out-of-scope files and commits a proposal', async () => {
    // A pending manual edit must become the base; an untracked scratch file must not.
    fs.appendFileSync(path.join(root, 'README.md'), 'manual\n');
    fs.writeFileSync(path.join(root, 'scratch.txt'), 'not for history\n');
    const run = await dispatchDocumentRun(win, {
      projectRoot: root,
      documentPath: 'docs/spec.md',
      instruction: 'Sharpen the goals.',
      scope: {
        wholeDocument: false,
        startLine: 5,
        endLine: 7,
        quote: '## Goals\n\nOld goals text.',
        heading: 'Goals',
      },
      candidates: [
        {
          id: 'c1',
          label: 'A',
          agentId: 'claude-code',
          agentName: 'Fake Claude',
          command: fakeAgent,
          isMain: true,
        },
      ],
    });
    expect(run.status).toBe('running');
    expect(git(root, 'log', '--format=%s', '-n', '1').trim()).toBe('Manual edits');
    expect(git(root, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('README.md');
    expect(git(root, 'status', '--porcelain', 'scratch.txt').trim()).toMatch(/^\?\? scratch.txt/);
    fs.rmSync(path.join(root, 'scratch.txt'));
    expect(run.baseSha).toBe(git(root, 'rev-parse', 'HEAD').trim());

    const finished = await waitForRunFinish(run.id);
    const c = finished.candidates[0];
    const proposalSha = String(c.commitSha);
    expect(c.status).toBe('done');
    expect(c.sessionId).toBe('sess-1');
    expect(c.rationale?.summary).toBe('Sharpened the goals');
    expect(c.rationale?.questions).toEqual(['ok?']);
    expect(c.outOfScopeFiles?.sort()).toEqual(['STRAY.txt', 'notes.tmp']);
    expect(c.outOfScopeHunks).toBeUndefined();
    expect(c.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(c.worktreePath).toBe(path.join(root, '.worktrees', 'parallel-doc-main'));
    expect(events.some((e) => e.type === 'log' && e.text.includes('Edit docs/spec.md'))).toBe(true);

    // The proposal commit carries only the document and readable trailers.
    const files = git(root, 'show', '--format=', '--name-only', proposalSha).trim();
    expect(files).toBe('docs/spec.md');
    const message = git(root, 'show', '-s', '--format=%B', proposalSha);
    expect(message).toContain('Sharpened the goals');
    expect(message).toContain('Parallel-Agent: Fake Claude');
    expect(message).toContain('Parallel-Scope: docs/spec.md#L5-L7');
    expect(message).toContain(`Parallel-Base: ${run.baseSha}`);

    // The canonical document is untouched until acceptance.
    expect(fs.readFileSync(path.join(root, 'docs', 'spec.md'), 'utf8')).toBe(DOC);
    expect(await getDocumentAtCommit(root, proposalSha, 'docs/spec.md')).toContain(
      'New goals text',
    );
    expect(await getDocumentDiff(root, run.baseSha, proposalSha, 'docs/spec.md')).toContain(
      '+New goals text',
    );

    // Records are persisted and reloadable.
    const listed = listDocumentRuns(root);
    expect(listed.map((r) => r.id)).toEqual([run.id]);
    expect(listed[0].status).toBe('finished');

    // Accept: one squashed integration commit with the run record.
    const { sha } = await acceptDocumentCandidate(root, run.id, 'c1');
    expect(sha).toBe(git(root, 'rev-parse', 'HEAD').trim());
    expect(fs.readFileSync(path.join(root, 'docs', 'spec.md'), 'utf8')).toContain('New goals text');
    const accepted = git(root, 'show', '--format=%B', '--name-only', sha);
    expect(accepted).toContain('Parallel-Run: ' + run.id);
    expect(accepted).toContain('Parallel-Candidate: A');
    expect(accepted).toContain('docs/spec.md');
    expect(accepted).toContain(`.parallel/runs/${run.id}.json`);
    expect(git(root, 'rev-list', '--count', 'HEAD').trim()).toBe('3');
    expect(listDocumentRuns(root)[0].status).toBe('accepted');
    await expect(acceptDocumentCandidate(root, run.id, 'c1')).rejects.toThrow(/already accepted/);

    // History for the document parses trailers and marks manual commits.
    const history = await getDocumentHistory(root, 'docs/spec.md', false);
    expect(history.map((h) => h.manual)).toEqual([false, true]);
    expect(history[0].trailers.Agent).toBe('Fake Claude');
    expect(history[0].body).not.toContain('Parallel-');
    const whole = await getDocumentHistory(root, 'docs/spec.md', true);
    expect(whole).toHaveLength(3);

    // Reverting the acceptance restores the document but keeps the run record.
    expect(await getDocumentCommitFiles(root, sha)).toEqual(['docs/spec.md']);
    const reverted = await revertDocumentCommit(root, sha);
    expect(reverted).toBe(git(root, 'rev-parse', 'HEAD').trim());
    expect(fs.readFileSync(path.join(root, 'docs', 'spec.md'), 'utf8')).toBe(DOC);
    expect(fs.existsSync(path.join(root, '.parallel', 'runs', `${run.id}.json`))).toBe(true);
    expect(git(root, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('docs/spec.md');
    expect(git(root, 'show', '-s', '--format=%B', 'HEAD')).toContain(`Parallel-Revert: ${sha}`);
    expect(listDocumentRuns(root).map((r) => r.id)).toEqual([run.id]);
  });

  it('refuses to reuse the main worktree while its candidate is still running', async () => {
    const binDir = path.dirname(fakeAgent);
    const slow = path.join(binDir, 'slow.sh');
    const gate = createGate(binDir);
    fs.writeFileSync(slow, `#!/bin/sh\n${gate.wait}\n`, { mode: 0o755 });
    const base = {
      projectRoot: root,
      documentPath: 'docs/spec.md',
      instruction: 'Slow.',
      scope: { wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
    };
    const running = await dispatchDocumentRun(win, {
      ...base,
      candidates: [
        {
          id: 'c1',
          label: 'A',
          agentId: 'claude-code',
          agentName: 'Slow',
          command: slow,
          isMain: true,
        },
      ],
    });
    await expect(
      dispatchDocumentRun(win, {
        ...base,
        candidates: [
          {
            id: 'c1',
            label: 'A',
            agentId: 'claude-code',
            agentName: 'Slow',
            command: slow,
            isMain: true,
          },
        ],
      }),
    ).rejects.toThrow(/main session is still working/);
    // An alternate-only run is fine meanwhile.
    const alt = await dispatchDocumentRun(win, {
      ...base,
      candidates: [
        {
          id: 'c1',
          label: 'B',
          agentId: 'claude-code',
          agentName: 'Slow',
          command: slow,
          isMain: false,
        },
      ],
    });
    // Rejecting a running run kills it and waits for it to settle before cleanup.
    const rejected = await rejectDocumentRun(root, running.id);
    expect(rejected.status).toBe('rejected');
    expect(rejected.candidates[0].status).toBe('cancelled');
    expect(listDocumentRuns(root).find((r) => r.id === running.id)?.status).toBe('rejected');
    gate.open();
    await waitForRunFinish(alt.id);
    await rejectDocumentRun(root, alt.id);
  });

  // Its own repository: the tests above share one and depend on its state.
  it('leaves what the user staged by hand out of its own commits', async () => {
    const solo = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-staged-'));
    git(solo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(solo, 'docs'));
    fs.writeFileSync(path.join(solo, 'docs', 'spec.md'), DOC);
    fs.writeFileSync(path.join(solo, 'README.md'), '# Readme\n');
    git(solo, 'add', '.');
    git(solo, 'commit', '-q', '-m', 'initial');

    // The user stages a new file of their own and edits a tracked one.
    fs.writeFileSync(path.join(solo, 'staged-by-user.md'), '# Not ours\n');
    git(solo, 'add', 'staged-by-user.md');
    fs.appendFileSync(path.join(solo, 'README.md'), 'manual edit\n');

    const base = await commitPendingEdits(solo);
    expect(git(solo, 'show', '--format=', '--name-only', base).trim()).toBe('README.md');
    const stillStaged = () => git(solo, 'status', '--porcelain', '--', 'staged-by-user.md').trim();
    expect(stillStaged()).toBe('A  staged-by-user.md');

    const run = await dispatchDocumentRun(win, {
      projectRoot: solo,
      documentPath: 'docs/spec.md',
      instruction: 'Sharpen the goals.',
      scope: { wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
      candidates: [
        {
          id: 'c1',
          label: 'A',
          agentId: 'claude-code',
          agentName: 'Fake Claude',
          command: fakeAgent,
          isMain: false,
        },
      ],
    });
    await waitForRunFinish(run.id);
    const { sha } = await acceptDocumentCandidate(solo, run.id, 'c1');
    expect(git(solo, 'show', '--format=', '--name-only', sha).trim().split('\n').sort()).toEqual([
      `.parallel/runs/${run.id}.json`,
      'docs/spec.md',
    ]);
    expect(stillStaged()).toBe('A  staged-by-user.md');
    fs.rmSync(solo, { recursive: true, force: true });
  });

  // Its own repository: partial acceptance writes the document rather than
  // merging the proposal, so it must not run against shared state.
  it(
    'accepts only the changes the reader kept, and refuses once the document moved',
    { timeout: GIT_HEAVY_TIMEOUT_MS },
    async () => {
      const partialRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-partial-'));
      git(partialRoot, 'init', '-q', '-b', 'main');
      fs.mkdirSync(path.join(partialRoot, 'docs'));
      fs.writeFileSync(path.join(partialRoot, 'docs', 'spec.md'), DOC);
      git(partialRoot, 'add', '.');
      git(partialRoot, 'commit', '-q', '-m', 'initial');

      // This candidate rewrites two paragraphs; the reader keeps one of them.
      const twoChanges = path.join(path.dirname(fakeAgent), 'fake-claude-two.sh');
      fs.writeFileSync(
        twoChanges,
        [
          '#!/bin/sh',
          'sed -i.bak "s/Intro paragraph./Sharper intro./;s/Old goals text./New goals text, sharper./" docs/spec.md && rm -f docs/spec.md.bak',
          'printf \'%s\\n\' \'{"type":"result","subtype":"success","session_id":"s","result":"```json\\n{\\"summary\\":\\"Two rewrites\\",\\"changes\\":[\\"intro\\",\\"goals\\"]}\\n```"}\'',
        ].join('\n') + '\n',
        { mode: 0o755 },
      );

      const dispatch = () =>
        dispatchDocumentRun(win, {
          projectRoot: partialRoot,
          documentPath: 'docs/spec.md',
          instruction: 'Sharpen it.',
          scope: { wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
          candidates: [
            {
              id: 'c1',
              label: 'A',
              agentId: 'claude-code',
              agentName: 'Fake Claude',
              command: twoChanges,
              isMain: false,
            },
          ],
        });

      const run = await dispatch();
      await waitForRunFinish(run.id);
      const kept = DOC.replace('Old goals text.', 'New goals text, sharper.');
      const { sha } = await acceptDocumentCandidate(partialRoot, run.id, 'c1', {
        content: kept,
        accepted: 1,
        total: 2,
      });

      // Only the kept change landed, in one commit holding the document and record.
      expect(fs.readFileSync(path.join(partialRoot, 'docs', 'spec.md'), 'utf8')).toBe(kept);
      expect(
        git(partialRoot, 'show', '--format=', '--name-only', sha).trim().split('\n').sort(),
      ).toEqual([`.parallel/runs/${run.id}.json`, 'docs/spec.md']);
      const message = git(partialRoot, 'show', '-s', '--format=%B', sha);
      expect(message).toContain('Parallel-Partial: 1/2 changes');
      expect(message).toContain('Parallel-Candidate: A');
      const record = listDocumentRuns(partialRoot)[0];
      expect(record.status).toBe('accepted');
      expect(record.partialAcceptance).toEqual({ accepted: 1, total: 2 });

      // Prose the renderer invented is refused: a composition is a mix of the
      // base and the candidate, never anything else.
      const second = await dispatch();
      await waitForRunFinish(second.id);
      await expect(
        acceptDocumentCandidate(partialRoot, second.id, 'c1', {
          content: `${kept}\nSomething no agent proposed.\n`,
          accepted: 1,
          total: 2,
        }),
      ).rejects.toThrow(/does not match the proposal/);
      expect(fs.readFileSync(path.join(partialRoot, 'docs', 'spec.md'), 'utf8')).toBe(kept);

      // An unrelated commit moves HEAD without touching the document, so the
      // composition still describes what is there and is allowed through.
      fs.writeFileSync(path.join(partialRoot, 'NOTES.md'), 'unrelated\n');
      git(partialRoot, 'add', 'NOTES.md');
      git(partialRoot, 'commit', '-q', '-m', 'unrelated');
      expect(git(partialRoot, 'rev-parse', 'HEAD').trim()).not.toBe(second.baseSha);
      const sharpened = kept.replace('Intro paragraph.', 'Sharper intro.');
      await acceptDocumentCandidate(partialRoot, second.id, 'c1', {
        content: sharpened,
        accepted: 1,
        total: 1,
      });
      expect(fs.readFileSync(path.join(partialRoot, 'docs', 'spec.md'), 'utf8')).toBe(sharpened);

      // A composition made from a base the document has left is refused, not
      // merged. Restore the phrases the fake agent rewrites so it has work to do;
      // dispatch commits that edit, so it becomes this run's base.
      fs.writeFileSync(path.join(partialRoot, 'docs', 'spec.md'), DOC);
      const third = await dispatch();
      await waitForRunFinish(third.id);
      fs.appendFileSync(path.join(partialRoot, 'docs', 'spec.md'), '\nA later thought.\n');
      await expect(
        acceptDocumentCandidate(partialRoot, third.id, 'c1', {
          content: kept,
          accepted: 1,
          total: 2,
        }),
      ).rejects.toThrow(/changes you picked no longer apply/);
      expect(fs.readFileSync(path.join(partialRoot, 'docs', 'spec.md'), 'utf8')).toContain(
        'A later thought.',
      );
      expect(listDocumentRuns(partialRoot).find((r) => r.id === third.id)?.status).toBe('stale');

      // Counts that do not describe a real choice, and content that would empty
      // the document, are rejected before any git runs.
      await expect(
        acceptDocumentCandidate(partialRoot, third.id, 'c1', {
          content: kept,
          accepted: 0,
          total: 2,
        }),
      ).rejects.toThrow(/Invalid partial acceptance counts/);
      await expect(
        acceptDocumentCandidate(partialRoot, third.id, 'c1', {
          content: '  ',
          accepted: 1,
          total: 2,
        }),
      ).rejects.toThrow(/cannot empty the document/);

      fs.rmSync(partialRoot, { recursive: true, force: true });
    },
  );

  it('rejects candidate specs that would smuggle flags into git or the CLI', async () => {
    const base = {
      projectRoot: root,
      documentPath: 'docs/spec.md',
      instruction: 'x',
      scope: { wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
    };
    const spec = {
      id: 'c1',
      label: 'A',
      agentId: 'claude-code',
      agentName: 'F',
      command: fakeAgent,
      isMain: true,
    };
    await expect(
      dispatchDocumentRun(win, {
        ...base,
        candidates: [{ ...spec, sessionLastSha: '--output=/tmp/x' }],
      }),
    ).rejects.toThrow(/sessionLastSha/);
    await expect(
      dispatchDocumentRun(win, {
        ...base,
        candidates: [{ ...spec, sessionId: '--dangerously-skip-permissions' }],
      }),
    ).rejects.toThrow(/sessionId/);
    await expect(
      dispatchDocumentRun(win, { ...base, candidates: [{ ...spec, agentId: 'opencode' }] }),
    ).rejects.toThrow(/no headless mode/);
    await expect(commitPendingEdits(root)).resolves.toMatch(/^[0-9a-f]{40}$/);
  });

  it('marks a proposal stale when the base moved and it conflicts, and rejects cleanly', async () => {
    // The revert above restored the original text, so the fake edit applies again.
    const run = await dispatchDocumentRun(win, {
      projectRoot: root,
      documentPath: 'docs/spec.md',
      instruction: 'Again.',
      scope: { wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
      candidates: [
        {
          id: 'c1',
          label: 'A',
          agentId: 'claude-code',
          agentName: 'Fake Claude',
          command: fakeAgent,
          isMain: false,
        },
      ],
    });
    const finished = await waitForRunFinish(run.id);
    const c = finished.candidates[0];
    expect(c.commitSha).toBeTruthy();
    // Alternates get seeded sandbox files; those must not count as strays.
    expect(c.outOfScopeFiles?.some((f) => f.startsWith('.claude/'))).toBe(false);

    // Meanwhile the user rewrites the same line by hand and commits it.
    fs.writeFileSync(
      path.join(root, 'docs', 'spec.md'),
      DOC.replace('Old goals text.', 'Hand-written goals.'),
    );
    git(root, 'commit', '-q', '-am', 'hand edit');
    await expect(acceptDocumentCandidate(root, run.id, 'c1')).rejects.toThrow(/no longer applies/);
    expect(listDocumentRuns(root).find((r) => r.id === run.id)?.status).toBe('stale');
    expect(git(root, 'status', '--porcelain', '--', 'docs').trim()).toBe('');
    expect(fs.readFileSync(path.join(root, 'docs', 'spec.md'), 'utf8')).toContain('Hand-written');

    const rejected = await rejectDocumentRun(root, run.id);
    expect(rejected.status).toBe('rejected');
    expect(fs.existsSync(c.worktreePath)).toBe(false);
    expect(git(root, 'branch', '--list', c.branch).trim()).toBe('');
    // The rejection is a metadata-only commit, invisible in the document history.
    expect(git(root, 'log', '--format=%s', '-n', '1').trim()).toBe('Reject proposals');
    const history = await getDocumentHistory(root, 'docs/spec.md', true);
    expect(history.map((h) => h.subject)).not.toContain('Reject proposals');
  });

  // Runs after the test above, which already replaced the text the fake agent
  // looks for, so this candidate finds nothing to change.
  it('records a candidate that changed nothing, and rejects it cleanly', async () => {
    const run = await dispatchDocumentRun(win, {
      projectRoot: root,
      documentPath: 'docs/spec.md',
      instruction: 'Again.',
      scope: { wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
      candidates: [
        {
          id: 'c1',
          label: 'A',
          agentId: 'claude-code',
          agentName: 'Fake Claude',
          command: fakeAgent,
          isMain: false,
        },
      ],
    });
    const finished = await waitForRunFinish(run.id);
    // The fake edit no longer matches (text already replaced) so nothing changes.
    expect(finished.candidates[0].noChanges).toBe(true);
    expect(finished.candidates[0].commitSha).toBeNull();
    await expect(acceptDocumentCandidate(root, run.id, 'c1')).rejects.toThrow(/no change/);
    const rejected = await rejectDocumentRun(root, run.id);
    expect(rejected.status).toBe('rejected');
    expect(fs.existsSync(finished.candidates[0].worktreePath)).toBe(false);
    expect(git(root, 'branch', '--list', finished.candidates[0].branch).trim()).toBe('');
    // The rejection is a metadata-only commit, invisible in the document history.
    expect(git(root, 'log', '--format=%s', '-n', '1').trim()).toBe('Reject proposals');
    const history = await getDocumentHistory(root, 'docs/spec.md', true);
    expect(history.map((h) => h.subject)).not.toContain('Reject proposals');
  });
});

describe('accepting and reverting leave the rest of the checkout alone', () => {
  const STAGED = 'staged-by-user.md';
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-undo-'));
    git(repo, 'init', '-q', '-b', 'main');
    // A hook installed below must run even where a global core.hooksPath is set.
    git(repo, 'config', 'core.hooksPath', path.join(repo, '.git', 'hooks'));
    fs.mkdirSync(path.join(repo, 'docs'));
    fs.writeFileSync(path.join(repo, 'docs', 'spec.md'), DOC);
    fs.writeFileSync(path.join(repo, 'README.md'), '# Readme\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'initial');
    // The app keeps a new file staged by hand out of its commits, so it is
    // still only in the index when an integration fails.
    fs.writeFileSync(path.join(repo, STAGED), '# Mine\n');
    git(repo, 'add', STAGED);
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  async function finishedProposal(): Promise<string> {
    const run = await dispatchDocumentRun(win, {
      projectRoot: repo,
      documentPath: 'docs/spec.md',
      instruction: 'Sharpen the goals.',
      scope: { wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
      candidates: [
        {
          id: 'c1',
          label: 'A',
          agentId: 'claude-code',
          agentName: 'Fake Claude',
          command: fakeAgent,
          isMain: false,
        },
      ],
    });
    await waitForRunFinish(run.id);
    return run.id;
  }

  /** Messages git prepared for the failed step; the user's next commit would open with one. */
  const leftoverMessages = () =>
    ['MERGE_MSG', 'SQUASH_MSG'].filter((name) => fs.existsSync(path.join(repo, '.git', name)));

  function expectStagedFileKept(): void {
    expect(fs.readFileSync(path.join(repo, STAGED), 'utf8')).toBe('# Mine\n');
    expect(git(repo, 'status', '--porcelain', '--', STAGED).trim()).toBe(`A  ${STAGED}`);
  }

  it('when the proposal conflicts with the moved document', async () => {
    const runId = await finishedProposal();
    const handWritten = DOC.replace('Old goals text.', 'Hand-written goals.');
    fs.writeFileSync(path.join(repo, 'docs', 'spec.md'), handWritten);
    git(repo, 'commit', '-q', '-m', 'hand edit', '--', 'docs/spec.md');

    await expect(acceptDocumentCandidate(repo, runId, 'c1')).rejects.toThrow(/no longer applies/);
    expectStagedFileKept();
    expect(fs.readFileSync(path.join(repo, 'docs', 'spec.md'), 'utf8')).toBe(handWritten);
    expect(git(repo, 'status', '--porcelain', '--', 'docs').trim()).toBe('');
    expect(leftoverMessages()).toEqual([]);
  });

  it('when the integration commit fails, keeping edits made meanwhile', async () => {
    const runId = await finishedProposal();
    // Stands in for a terminal agent writing while the commit runs.
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho "written meanwhile" >> README.md\nexit 1\n', {
      mode: 0o755,
    });

    await expect(acceptDocumentCandidate(repo, runId, 'c1')).rejects.toThrow(/commit failed/);
    expectStagedFileKept();
    expect(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')).toContain('written meanwhile');
    expect(fs.readFileSync(path.join(repo, 'docs', 'spec.md'), 'utf8')).toBe(DOC);
    expect(listDocumentRuns(repo).find((r) => r.id === runId)?.status).toBe('finished');
  });

  it('when the document is not UTF-8, keeping its bytes', async () => {
    // Latin-1 "Café": é is the single byte 0xE9, which UTF-8 decoding replaces.
    const latin1 = Buffer.concat([Buffer.from(DOC), Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x0a])]);
    fs.writeFileSync(path.join(repo, 'docs', 'spec.md'), latin1);
    git(repo, 'commit', '-q', '-m', 'latin-1', '--', 'docs/spec.md');
    const runId = await finishedProposal();
    const sha = listDocumentRuns(repo).find((r) => r.id === runId)?.candidates[0]?.commitSha;
    const proposed = execFileSync('git', ['show', `${sha}:docs/spec.md`], { cwd: repo });
    expect(proposed.includes(0xe9)).toBe(true);

    const decoded = `${DOC}Caf�\n`.replace('Old goals text.', 'New goals text, sharper.');
    await expect(
      acceptDocumentCandidate(repo, runId, 'c1', { content: decoded, accepted: 1, total: 2 }),
    ).rejects.toThrow(/UTF-8/);
    expect(fs.readFileSync(path.join(repo, 'docs', 'spec.md')).equals(latin1)).toBe(true);
    expectStagedFileKept();
  });

  const comments = () => path.join(repo, '.parallel', 'annotations.json');
  const trackedStatus = () => git(repo, 'status', '--porcelain', '--untracked-files=no').trim();

  it('when a revert conflicts with later edits', async () => {
    // The app's own files that git does not track yet: an open proposal and comments.
    const openRun = await finishedProposal();
    fs.writeFileSync(comments(), 'unsaved comments\n');
    const write = (text: string, message: string) => {
      fs.writeFileSync(path.join(repo, 'docs', 'spec.md'), DOC.replace('Old goals text.', text));
      git(repo, 'commit', '-q', '-m', message, '--', 'docs/spec.md');
    };
    write('Second goals.', 'second');
    const second = git(repo, 'rev-parse', 'HEAD').trim();
    write('Third goals.', 'third');
    const third = git(repo, 'rev-parse', 'HEAD').trim();

    await expect(revertDocumentCommit(repo, second)).rejects.toThrow(/Could not undo this change/);
    expectStagedFileKept();
    expect(fs.readFileSync(path.join(repo, 'docs', 'spec.md'), 'utf8')).toContain('Third goals.');
    expect(trackedStatus()).toBe(`A  ${STAGED}`);
    expect(() => git(repo, 'rev-parse', '-q', '--verify', 'REVERT_HEAD')).toThrow();
    expect(leftoverMessages()).toEqual([]);
    expect(listDocumentRuns(repo).map((r) => r.id)).toContain(openRun);
    expect(fs.readFileSync(comments(), 'utf8')).toBe('unsaved comments\n');

    // Nothing of the failed revert is left in the way of the next one.
    await revertDocumentCommit(repo, third);
    expect(fs.readFileSync(path.join(repo, 'docs', 'spec.md'), 'utf8')).toContain('Second goals.');
    expectStagedFileKept();
  });

  it('when a revert conflicts with comments made since, keeping them', async () => {
    fs.mkdirSync(path.dirname(comments()));
    fs.writeFileSync(comments(), 'saved comments\n');
    fs.writeFileSync(path.join(repo, 'docs', 'spec.md'), DOC.replace('Old goals text.', 'Second.'));
    git(repo, 'add', '-f', '--', '.parallel/annotations.json');
    git(repo, 'commit', '-q', '-m', 'second', '--', 'docs/spec.md', '.parallel/annotations.json');
    const second = git(repo, 'rev-parse', 'HEAD').trim();
    fs.writeFileSync(comments(), 'saved comments\nnew comment\n');

    await expect(revertDocumentCommit(repo, second)).rejects.toThrow(/Could not undo this change/);
    expect(fs.readFileSync(comments(), 'utf8')).toBe('saved comments\nnew comment\n');
    expectStagedFileKept();
  });

  it('when git refuses to start a revert, keeping the edit it refused over', async () => {
    // A proposal note edits a committed run record, which no pre-revert commit saves.
    const record = path.join(repo, '.parallel', 'runs', 'r1.json');
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, '{}\n');
    fs.writeFileSync(path.join(repo, 'docs', 'spec.md'), DOC.replace('Old goals text.', 'Second.'));
    git(repo, 'add', '-f', '--', '.parallel/runs/r1.json');
    git(repo, 'commit', '-q', '-m', 'second', '--', 'docs/spec.md', '.parallel/runs/r1.json');
    const second = git(repo, 'rev-parse', 'HEAD').trim();
    fs.writeFileSync(record, '{"note":"keep me"}\n');

    await expect(revertDocumentCommit(repo, second)).rejects.toThrow(/Could not undo this change/);
    expect(fs.readFileSync(record, 'utf8')).toBe('{"note":"keep me"}\n');
    expect(fs.readFileSync(path.join(repo, 'docs', 'spec.md'), 'utf8')).toContain('Second.');
    expectStagedFileKept();
  });

  it('when a revert undoes a rename, leaving neither side staged', async () => {
    git(repo, 'mv', 'README.md', 'docs/readme.md');
    git(repo, 'commit', '-q', '-m', 'move readme', '--', 'README.md', 'docs/readme.md');
    const moved = git(repo, 'rev-parse', 'HEAD').trim();
    expect(await getDocumentCommitFiles(repo, moved)).toEqual(['README.md', 'docs/readme.md']);

    await revertDocumentCommit(repo, moved);
    expect(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('# Readme\n');
    expect(fs.existsSync(path.join(repo, 'docs', 'readme.md'))).toBe(false);
    expect(trackedStatus()).toBe(`A  ${STAGED}`);
  });
});

describe('a document whose name git could read as a pattern', () => {
  let repo: string;
  let binDir: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-pathspec-'));
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docws-pathspec-bin-'));
    git(repo, 'init', '-q', '-b', 'main');
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  /** Commits `documentPath` and returns a finished run whose proposal sharpens its goals. */
  async function finishedProposal(documentPath: string): Promise<string> {
    fs.writeFileSync(path.join(repo, documentPath), DOC);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'initial');
    const command = path.join(binDir, 'agent.sh');
    fs.writeFileSync(
      command,
      [
        '#!/bin/sh',
        `sed -i.bak 's/Old goals text./Clearer goals./' '${documentPath}'`,
        `rm '${documentPath}.bak'`,
        `printf '%s\\n' '{"type":"result","subtype":"success","result":"Revised the goals."}'`,
      ].join('\n'),
      { mode: 0o755 },
    );
    const run = await dispatchDocumentRun(win, {
      projectRoot: repo,
      documentPath,
      instruction: 'Sharpen the goals.',
      scope: { wholeDocument: true },
      candidates: [
        {
          id: 'c1',
          label: 'A',
          agentId: 'claude-code',
          agentName: 'Test agent',
          command,
          isMain: false,
        },
      ],
    });
    expect((await waitForRunFinish(run.id)).candidates[0]?.status).toBe('done');
    return run.id;
  }

  const filesOf = (sha: string) =>
    git(repo, 'show', '--format=', '--name-only', '-z', sha).split('\0').filter(Boolean).sort();
  const trackedStatus = () => git(repo, 'status', '--porcelain', '-z', '--untracked-files=no');

  it('accepts and reverts it without sweeping in a file the pattern matches', async () => {
    // As a pattern, `[2024]` matches the single character `2`.
    const runId = await finishedProposal('notes [2024].md');
    // The base moves on, and the user stages a new file of their own.
    fs.writeFileSync(path.join(repo, 'other.md'), 'other\n');
    git(repo, 'add', 'other.md');
    git(repo, 'commit', '-q', '-m', 'unrelated');
    fs.writeFileSync(path.join(repo, 'notes 2.md'), 'mine\n');
    git(repo, 'add', 'notes 2.md');

    const { sha } = await acceptDocumentCandidate(repo, runId, 'c1');
    expect(filesOf(sha)).toEqual([`.parallel/runs/${runId}.json`, 'notes [2024].md']);
    expect(fs.readFileSync(path.join(repo, 'notes [2024].md'), 'utf8')).toBe(
      DOC.replace('Old goals text.', 'Clearer goals.'),
    );
    expect(trackedStatus()).toBe('A  notes 2.md\0');

    const reverted = await revertDocumentCommit(repo, sha);
    expect(filesOf(reverted)).toEqual(['notes [2024].md']);
    expect(fs.readFileSync(path.join(repo, 'notes [2024].md'), 'utf8')).toBe(DOC);
    expect(trackedStatus()).toBe('A  notes 2.md\0');
  });

  // Windows file names cannot contain `:`.
  it.skipIf(process.platform === 'win32')(
    'accepts it when the name reads as pathspec magic',
    async () => {
      // As magic, `:!x.md` means every file except `x.md`.
      const runId = await finishedProposal(':!x.md');

      const { sha } = await acceptDocumentCandidate(repo, runId, 'c1');
      expect(filesOf(sha)).toEqual([`.parallel/runs/${runId}.json`, ':!x.md']);
      expect(trackedStatus()).toBe('');
    },
  );

  it('shows the history and changes of that document alone', async () => {
    const doc = 'notes [2024].md';
    const write = (file: string, text: string) => fs.writeFileSync(path.join(repo, file), text);
    write(doc, '# 2024\n');
    write('notes 2.md', '# Two\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'initial');
    write('notes 2.md', '# Two, edited\n');
    git(repo, 'commit', '-q', '-am', 'edit two');
    write(doc, '# 2024, edited\n');
    write('notes 2.md', '# Two, edited again\n');
    git(repo, 'commit', '-q', '-am', 'edit both');
    const both = git(repo, 'rev-parse', 'HEAD').trim();

    const history = await getDocumentHistory(repo, doc, false);
    expect(history.map((entry) => entry.subject)).toEqual(['edit both', 'initial']);
    const diff = await getDocumentDiff(repo, `${both}^`, both, doc);
    expect(diff).toContain('+# 2024, edited');
    expect(diff).not.toContain('notes 2.md');
  });
});

describe('readDocumentSnapshot git state', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docsnap-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function commitFiles(): void {
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'spec.md'), '# Spec\n');
    fs.writeFileSync(path.join(dir, 'README.md'), '# Readme\n');
    fs.mkdirSync(path.join(dir, '.parallel'));
    fs.writeFileSync(path.join(dir, '.parallel', 'run.json'), '{}\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'initial');
  }

  it('counts a tracked edit elsewhere as dirty', async () => {
    commitFiles();
    fs.appendFileSync(path.join(dir, 'README.md'), 'edit\n');
    const snap = await readDocumentSnapshot(dir, 'spec.md');
    expect(snap.dirty).toBe(true);
    expect(snap.branch).toBe('main');
    expect(snap.headSha).toBe(git(dir, 'rev-parse', 'HEAD').trim());
  });

  it('ignores untracked files and run records', async () => {
    commitFiles();
    fs.writeFileSync(path.join(dir, 'scratch.txt'), 'scratch\n');
    fs.appendFileSync(path.join(dir, '.parallel', 'run.json'), 'changed\n');
    const snap = await readDocumentSnapshot(dir, 'spec.md');
    expect(snap.dirty).toBe(false);
  });

  it('reports detached HEAD without a branch', async () => {
    commitFiles();
    git(dir, 'checkout', '-q', '--detach');
    const snap = await readDocumentSnapshot(dir, 'spec.md');
    expect(snap.branch).toBeNull();
    expect(snap.headSha).toBe(git(dir, 'rev-parse', 'HEAD').trim());
  });

  it('reports an unborn branch with no HEAD sha', async () => {
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'spec.md'), '# Spec\n');
    const snap = await readDocumentSnapshot(dir, 'spec.md');
    expect(snap).toMatchObject({ headSha: null, branch: 'main', dirty: false, missing: false });
  });
});
