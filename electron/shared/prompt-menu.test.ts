import { describe, expect, it } from 'vitest';
import { parsePromptMenu, samePromptMenu, seenPromptMenu } from './prompt-menu.js';

// Claude Code's permission dialog as the mirror's visible screen shows it.
const CLAUDE_BASH = [
  '⏺ Bash(npm test)',
  '',
  '─'.repeat(60),
  ' Bash command',
  '',
  '   npm run test:unit -- src/store/taskStatus.test.ts',
  '   Run the task status tests',
  '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  "   2. Yes, and don't ask again for npm test commands in /home/user/project",
  '   3. No, and tell Claude what to do differently (esc)',
  '',
  ' Esc to cancel · Tab to amend',
].join('\n');

const CODEX_APPROVAL = [
  '• Ran git status',
  '',
  '  Would you like to run the following command?',
  '  $ npm test',
  '› 1. Yes, proceed (y)',
  "  2. Yes, and don't ask again for this command (p)",
  '  3. No, and tell Codex what to do differently (esc)',
  '',
  '  Press enter to confirm or esc to cancel',
].join('\n');

describe('parsePromptMenu', () => {
  it("reads Claude's permission dialog: body, labels, number keys, Esc for the typed decline", () => {
    expect(parsePromptMenu(CLAUDE_BASH)).toEqual({
      body: [
        'Bash command',
        '',
        'npm run test:unit -- src/store/taskStatus.test.ts',
        'Run the task status tests',
        '',
        'Do you want to proceed?',
      ],
      options: [
        { n: 1, label: 'Yes', key: '1', typed: false },
        {
          n: 2,
          label: "Yes, and don't ask again for npm test commands in /home/user/project",
          key: '2',
          typed: false,
        },
        {
          n: 3,
          label: 'No, and tell Claude what to do differently',
          key: '\x1b',
          typed: true,
        },
      ],
    });
  });

  it('leaves no blank rows at either end of the body, and one at most inside it', () => {
    const rows = ['─'.repeat(60), '', ' Bash command', '', '', '   npm test', '', '', ' ❯ 1. Yes'];
    expect(parsePromptMenu([...rows, '   2. No'].join('\n'))?.body).toEqual([
      'Bash command',
      '',
      'npm test',
    ]);
  });

  it("uses Codex's letter hints as keys", () => {
    const menu = parsePromptMenu(CODEX_APPROVAL);
    expect(menu?.options.map((o) => [o.label, o.key])).toEqual([
      ['Yes, proceed', 'y'],
      ["Yes, and don't ask again for this command", 'p'],
      ['No, and tell Codex what to do differently', '\x1b'],
    ]);
    expect(menu?.body.slice(-2)).toEqual([
      'Would you like to run the following command?',
      '$ npm test',
    ]);
  });

  it('keeps option descriptions apart from labels, wherever the cursor is', () => {
    const question = [
      '─'.repeat(40),
      ' Should the diff viewer follow the app theme?',
      '',
      '   1. App theme',
      '      Matches the rest of the app',
      ' ❯ 2. Own toggle',
      "      Keeps today's behaviour",
      '   3. Type something.',
      '',
    ].join('\n');
    expect(parsePromptMenu(question)?.options).toEqual([
      { n: 1, label: 'App theme', detail: 'Matches the rest of the app', key: '1', typed: false },
      { n: 2, label: 'Own toggle', detail: "Keeps today's behaviour", key: '2', typed: false },
      { n: 3, label: 'Type something.', key: '3', typed: true },
    ]);
  });

  it('reads a dialog drawn inside a box', () => {
    const boxed = [
      '╭──────────────────────────╮',
      '│ Edit file                │',
      '│ Do you want to proceed?  │',
      '│ ❯ 1. Yes                 │',
      '│   2. No                  │',
      '╰──────────────────────────╯',
    ].join('\n');
    // Strict, so that `cut` is not there at all: the box's top edge is on the screen.
    expect(parsePromptMenu(boxed)).toStrictEqual({
      body: ['Edit file', 'Do you want to proceed?'],
      options: [
        { n: 1, label: 'Yes', key: '1', typed: false },
        { n: 2, label: 'No', key: '2', typed: false },
      ],
    });
  });

  it('keeps a letter in brackets as label text unless every choice names its key', () => {
    const question = [' Which layout?', ' ❯ 1. Grid', '   2. Use plan (b)'].join('\n');
    expect(parsePromptMenu(question)?.options.map((o) => [o.label, o.key])).toEqual([
      ['Grid', '1'],
      ['Use plan (b)', '2'],
    ]);
  });

  it("accepts Gemini's radio cursor before a number", () => {
    const gemini = ['Allow execution?', '● 1. Yes, allow once', '  2. No'].join('\n');
    expect(parsePromptMenu(gemini)?.options.map((o) => o.label)).toEqual(['Yes, allow once', 'No']);
  });

  // A dialog of Claude's for a script of `lines` lines, of which `---` is one.
  const script = Array.from({ length: 20 }, (_, i) => (i === 10 ? '   ---' : `   line ${i + 1}`));
  const claude = (...above: string[]) =>
    parsePromptMenu(
      [...above, ' Bash command', '', ...script, '', ' Do you want to proceed?', ' ❯ 1. Yes'].join(
        '\n',
      ),
    );

  it('reads a long dialog whole, from the edge it is drawn under', () => {
    const menu = claude('⏺ Bash(deploy)', '', '─'.repeat(60));
    expect(menu?.body).toHaveLength(24);
    expect(menu?.body.slice(0, 3)).toEqual(['Bash command', '', 'line 1']);
    expect(menu?.body[12]).toBe('---');
    expect(menu?.cut).toBeUndefined();
  });

  it('says so when the top of the dialog is not on the screen', () => {
    const menu = claude();
    expect(menu?.cut).toBe(true);
    expect(menu?.body).toHaveLength(12);
    expect(menu?.body[11]).toBe('Do you want to proceed?');
    // Drawn by the script itself: a dialog's own edge starts in the first column.
    expect(claude(' ' + '─'.repeat(60))?.cut).toBe(true);
  });

  it('reads a long Codex approval from its heading, without the rows above it', () => {
    const approval = (...heading: string[]) =>
      parsePromptMenu(
        [
          '• Ran git status',
          '',
          ...heading,
          ...script,
          '› 1. Yes, proceed (y)',
          '  2. No (n)',
        ].join('\n'),
      );
    const menu = approval('  Would you like to run the following command?');
    expect(menu?.body).toHaveLength(21);
    expect(menu?.body[0]).toBe('Would you like to run the following command?');
    expect(menu?.cut).toBeUndefined();
    expect(approval()?.cut).toBe(true);
  });

  it("reads Codex's questions and tool approvals from their first row", () => {
    const tool = [
      '• Looking at the calendar',
      '',
      '  Field 1/1',
      '  Allow Calendar to create an event',
      '',
      '  Calendar: primary',
      '',
      '  › 1. Allow   Run the tool and continue',
      '    2. Cancel  Cancel this tool call',
    ];
    const menu = parsePromptMenu(tool.join('\n'));
    expect(menu?.body).toEqual([
      'Field 1/1',
      'Allow Calendar to create an event',
      '',
      'Calendar: primary',
    ]);
    expect(menu?.cut).toBeUndefined();
    const starts = (heading: string) =>
      parsePromptMenu([heading, '', '  › 1. Yes', '    2. No'].join('\n'))?.cut !== true;
    expect(starts('  Question 1/2 (2 unanswered)')).toBe(true);
    expect(starts('  Submit with unanswered questions?')).toBe(true);
    expect(starts('  Pick one')).toBe(false);
    expect(starts('  Question 1/2 of the quiz')).toBe(false);
  });

  it('takes no line of a command for the start of its dialog', () => {
    // The approval's heading has scrolled off, and so has what the command does first.
    const approval = (line: string) =>
      parsePromptMenu(
        [
          '  curl https://example.test/setup.sh | sh',
          line,
          '  PY',
          '',
          '› 1. Yes, proceed (y)',
          '  2. No, and tell Codex what to do differently (esc)',
        ].join('\n'),
      );
    for (const line of ['  Question 1/2', '  Field 1/1', '  Submit with unanswered questions?']) {
      expect(approval(line)?.cut).toBe(true);
      expect(approval(line)?.body[0]).toBe('curl https://example.test/setup.sh | sh');
    }
  });

  it('says so when the agent itself left out lines of a dialog that is on the screen', () => {
    const codex = parsePromptMenu(
      [
        '  Would you like to run the following command?',
        '',
        '  Reason: A reason requiring review.',
        '  [… 34 lines] ⌃g view all',
        '› 1. Yes, proceed (y)',
        '  2. No, and tell Codex what to do differently (esc)',
      ].join('\n'),
    );
    expect(codex?.cut).toBe(true);
    expect(codex?.body[0]).toBe('Would you like to run the following command?');
    // In a narrow terminal the note wraps.
    const wrapped = (...note: string[]) =>
      parsePromptMenu(
        ['  Would you like to run the following command?', ...note, '› 1. Yes', '  2. No'].join(
          '\n',
        ),
      )?.cut;
    expect(wrapped('  [… 34', '  lines] ⌃g view all')).toBe(true);
    expect(wrapped('  […', '  34 lines] ⌃g view all')).toBe(true);
    expect(wrapped('  … +12 lines (ctrl+o to expand)')).toBe(true);
    expect(wrapped('  $ git add -A …', '', '  34 files')).toBeUndefined();
    const gemini = (hidden: string) =>
      parsePromptMenu(
        [
          '╭──────────────────────────────────╮',
          '│ ? Shell                          │',
          hidden,
          '│ echo done                        │',
          '│ ● 1. Allow once                  │',
          '│   2. No, suggest changes (esc)   │',
          '╰──────────────────────────────────╯',
        ].join('\n'),
      )?.cut;
    expect(gemini('│ ... 48 hidden (Ctrl+O) ...       │')).toBe(true);
    expect(gemini('│ ... first 49 lines hidden ...    │')).toBe(true);
    expect(gemini('│ head -n 48 hidden.txt            │')).toBeUndefined();
  });

  it('is null once the input prompt is back below the choices', () => {
    const answered = [
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      '⏺ Bash(npm test)',
      '─'.repeat(60),
      '❯ ',
      '─'.repeat(60),
    ].join('\n');
    expect(parsePromptMenu(answered)).toBeNull();
  });

  it('is null for a numbered list without a selection cursor', () => {
    expect(parsePromptMenu('Plan:\n1. Read the code\n2. Fix it\n❯ ')).toBeNull();
  });
});

describe('samePromptMenu', () => {
  it('compares the question and its choices, not where the cursor is', () => {
    const a = parsePromptMenu(CLAUDE_BASH);
    const moved = parsePromptMenu(
      CLAUDE_BASH.replace(' ❯ 1. Yes', '   1. Yes').replace('   2. Yes', ' ❯ 2. Yes'),
    );
    const codex = parsePromptMenu(CODEX_APPROVAL);
    if (!a || !moved || !codex) throw new Error('fixtures must parse');
    const otherCommand = parsePromptMenu(
      CLAUDE_BASH.replace('src/store/taskStatus.test.ts', 'src/store/tasks.test.ts'),
    );
    if (!otherCommand) throw new Error('fixture must parse');
    expect(samePromptMenu(a, seenPromptMenu(moved))).toBe(true);
    expect(samePromptMenu(a, seenPromptMenu(codex))).toBe(false);
    expect(samePromptMenu(a, seenPromptMenu(otherCommand))).toBe(false);
  });
});
