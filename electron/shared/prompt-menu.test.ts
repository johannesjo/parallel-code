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

  /** The third and last option's detail once `below` follows it, without a blank row between. */
  const lastDetail = (dialog: string, last: string, ...below: string[]) => {
    const [above] = dialog.split(last);
    return parsePromptMenu([`${above}${last}`, ...below].join('\n'))?.options[2]?.detail;
  };
  const CLAUDE_LAST = '   3. No, and tell Claude what to do differently (esc)';
  const CODEX_LAST = '  3. No, and tell Codex what to do differently (esc)';

  it('keeps the wrapped rest of the last option', () => {
    const dialog = [
      '─'.repeat(60),
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      "   3. Yes, and don't ask again for npm test commands in",
      '      /home/me/shop',
      '      and /home/me/shop-api',
      '',
      '      Esc to cancel',
    ].join('\n');
    const last = {
      n: 3,
      label: "Yes, and don't ask again for npm test commands in",
      detail: '/home/me/shop and /home/me/shop-api',
      key: '3',
      typed: false,
    };
    expect(parsePromptMenu(dialog)?.options[2]).toEqual(last);
    // The cursor may be on the last option itself.
    const moved = dialog.replace(' ❯ 1.', '   1.').replace('   3.', ' ❯ 3.');
    expect(parsePromptMenu(moved)?.options[2]).toEqual(last);
    expect(lastDetail(CODEX_APPROVAL, CODEX_LAST, '     in /home/me/shop')).toBe(
      'in /home/me/shop',
    );
  });

  it('drops a hint right below the last option', () => {
    const claudeHint = ' Esc to cancel · Tab to amend';
    const codexHint = '  Press enter to confirm or esc to cancel';
    expect(lastDetail(CLAUDE_BASH, CLAUDE_LAST, claudeHint)).toBeUndefined();
    expect(lastDetail(CODEX_APPROVAL, CODEX_LAST, codexHint)).toBeUndefined();
    // Below wrapped text, only the hint goes.
    expect(lastDetail(CLAUDE_BASH, CLAUDE_LAST, '      in /home/me/shop', claudeHint)).toBe(
      'in /home/me/shop',
    );
  });

  it('shows a row that lines up with the last label even if it reads like a hint', () => {
    expect(lastDetail(CLAUDE_BASH, CLAUDE_LAST, '      Esc to cancel')).toBe('Esc to cancel');
  });

  it('keeps the wrapped rest of the last option inside a box, without the box', () => {
    const boxed = [
      '╭──────────────────────────╮',
      '│ ❯ 1. Yes                 │',
      '│   2. Yes, always in      │',
      '│      /home/me/shop       │',
      '│ Esc to cancel            │',
      '╰──────────────────────────╯',
    ];
    expect(parsePromptMenu(boxed.join('\n'))?.options[1]?.detail).toBe('/home/me/shop');
    const noHint = boxed.filter((row) => !row.includes('Esc'));
    expect(parsePromptMenu(noHint.join('\n'))?.options[1]?.detail).toBe('/home/me/shop');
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

  // A dialog in a terminal too narrow for its choices: they wrap to the label's column.
  const codexApproval = (...choices: string[]) =>
    parsePromptMenu(
      [
        '  Would you like to run the following command?',
        '  $ npm test',
        ...choices,
        '',
        '  Press enter to confirm or esc to cancel',
      ].join('\n'),
    )?.options;

  it('reads the key hints of choices that wrap, the last one included', () => {
    expect(
      codexApproval(
        '› 1. Yes, proceed (y)',
        "  2. Yes, and don't ask again for",
        '     this command (p)',
        '  3. No, and tell Codex what to',
        '     do differently (esc)',
      ),
    ).toEqual([
      { n: 1, label: 'Yes, proceed', key: 'y', typed: false },
      {
        n: 2,
        label: "Yes, and don't ask again for",
        detail: 'this command',
        key: 'p',
        typed: false,
      },
      {
        n: 3,
        label: 'No, and tell Codex what to',
        detail: 'do differently',
        key: '\x1b',
        typed: true,
      },
    ]);
  });

  it('reads a wrapped (esc) and typed choice that is not the last, in any dialog', () => {
    const claude = [
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No, and tell',
      '      Claude what to do',
      '      differently (esc)',
      '   3. Never',
    ].join('\n');
    expect(parsePromptMenu(claude)?.options[1]).toEqual({
      n: 2,
      label: 'No, and tell',
      detail: 'Claude what to do differently',
      key: '\x1b',
      typed: true,
    });
  });

  it('leaves no empty text when the hint wraps alone', () => {
    expect(codexApproval('› 1. Yes, proceed', '     (y)', '  2. No', '     (esc)')).toEqual([
      { n: 1, label: 'Yes, proceed', key: 'y', typed: false },
      { n: 2, label: 'No', key: '\x1b', typed: false },
    ]);
  });

  it('takes the hint at the end of a wrapped choice, not brackets where it wraps', () => {
    expect(
      codexApproval('› 1. Yes, use plan (b)', '     from now on (p)', '  2. No (n)')?.[0],
    ).toEqual({ n: 1, label: 'Yes, use plan (b)', detail: 'from now on', key: 'p', typed: false });
  });

  it('takes no key and no typed answer from descriptions', () => {
    const question = [
      ' How should the dialog close?',
      ' ❯ 1. Button',
      '      As in the first plan (a)',
      '   2. Keyboard',
      '      Closes on Escape (esc)',
      '   3. Input',
      '      Users type something (c)',
      '',
      ' Esc to cancel',
    ].join('\n');
    expect(parsePromptMenu(question)?.options).toEqual([
      { n: 1, label: 'Button', detail: 'As in the first plan (a)', key: '1', typed: false },
      { n: 2, label: 'Keyboard', detail: 'Closes on Escape (esc)', key: '2', typed: false },
      { n: 3, label: 'Input', detail: 'Users type something (c)', key: '3', typed: false },
    ]);
  });

  it('takes no key and no typed answer from the description of a choice that starts with No', () => {
    const described = (label: string, description: string, ...more: string[]) => {
      const rows = [' Pick one', ' ❯ 1. Yes', '      Adds it', `   2. ${label}`];
      const menu = parsePromptMenu([...rows, `      ${description}`, ...more].join('\n'));
      return menu?.options[1];
    };
    const plain = (label: string, detail: string) => ({
      n: 2,
      label,
      detail,
      key: '2',
      typed: false,
    });
    const escape = 'Close only on the Escape key (Esc)';
    expect(described('No', escape, '   3. Later')).toEqual(plain('No', escape));
    const palette = 'Users type something in the palette';
    expect(described('No', palette, '   3. Later')).toEqual(plain('No', palette));
    // Claude ends its own questions with this choice; those have descriptions.
    expect(described('No, keep it', escape, '   3. Type something.')).toEqual(
      plain('No, keep it', escape),
    );
  });

  it("takes no key from a description in Codex's forms", () => {
    const form = ['  Question 1/1', '  › 1. Yes', '    2. No, thanks', '       Leaves it (esc)'];
    expect(parsePromptMenu(form.join('\n'))?.options[1]).toEqual({
      n: 2,
      label: 'No, thanks',
      detail: 'Leaves it (esc)',
      key: '2',
      typed: false,
    });
  });

  it('does not take the rows under the choices for the text of the last one', () => {
    const rows = [' Proceed?', ' ❯ 1. Yes', '   2. No', ' Press n to decline (esc)'];
    expect(parsePromptMenu(rows.join('\n'))?.options[1]).toEqual({
      n: 2,
      label: 'No',
      key: '2',
      typed: false,
    });
  });

  it('reads a wrapped last choice inside a box', () => {
    const boxed = [
      '╭──────────────────────╮',
      '│ Apply this change?   │',
      '│ ● 1. Allow once      │',
      '│   2. No, suggest     │',
      '│      changes (esc)   │',
      '╰──────────────────────╯',
    ].join('\n');
    expect(parsePromptMenu(boxed)?.options[1]).toEqual({
      n: 2,
      label: 'No, suggest',
      detail: 'changes',
      key: '\x1b',
      typed: false,
    });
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

  /** Two reads of a dialog, the second with `to` in place of `from`. */
  const sameAfter = (dialog: string, from: string, to: string) => {
    const seen = parsePromptMenu(dialog);
    const now = parsePromptMenu(dialog.replace(from, to));
    if (!seen || !now || !dialog.includes(from)) throw new Error('fixtures must parse');
    return samePromptMenu(now, seenPromptMenu(seen));
  };
  const LASTING = [
    '─'.repeat(60),
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    "   2. Yes, and don't ask again for npm test commands in",
    '      /home/me/shop',
    '   3. No',
  ].join('\n');

  it("tells dialogs apart that differ only in one option's detail", () => {
    expect(sameAfter(LASTING, '/home/me/shop', '/home/me')).toBe(false);
    expect(sameAfter(LASTING, '      /home/me/shop\n', '')).toBe(false);
    // The same text below another option permits something else.
    const moved = LASTING.replace('      /home/me/shop\n', '') + '\n      /home/me/shop';
    expect(sameAfter(LASTING, LASTING, moved)).toBe(false);
  });

  it('takes a detail that a resize only wrapped anew for the same', () => {
    const question = [
      '─'.repeat(40),
      ' Which cache?',
      ' ❯ 1. Redis',
      '      Shared between servers, kept in /var/lib/redis',
      '   2. Type something.',
      '─'.repeat(40),
      '   3. Chat about this',
    ].join('\n');
    expect(sameAfter(question, 'between servers', 'between\n      servers')).toBe(true);
    // A word longer than the row is broken inside.
    expect(sameAfter(question, '/var/lib/redis', '/var/li\n      b/redis')).toBe(true);
    // The rule between two options is as wide as the terminal.
    expect(sameAfter(question, '─\n   3.', '─────\n   3.')).toBe(true);
  });
});
