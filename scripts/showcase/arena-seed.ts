/**
 * Seeds a finished Arena match for the `arena` scene: three contestants, each
 * with a real worktree and branch holding its take on the same prompt, and the
 * saved match (arena-history.json) that the results screen reopens. No agent
 * runs; the app derives the changed files and diffs from the branches.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FORECAST_SOURCE } from './chats';
import { commit, git, writeFiles } from './demo-workspace';

export const ARENA_PROMPT = 'Add a 5-day forecast view with weekday labels and min/max temperature';

const lines = (...parts: string[]): string => `${parts.join('\n')}\n`;

const FORECAST_TYPES = lines(
  FORECAST_SOURCE.trimEnd(),
  '',
  'export interface DayForecast {',
  '  weekday: string;',
  '  min: number;',
  '  max: number;',
  '  rainChance: number;',
  '}',
  '',
  'const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];',
  '',
  'export const fiveDay = (city: string, start = new Date()): DayForecast[] =>',
  '  Array.from({ length: 5 }, (_, i) => {',
  '    const day = new Date(start.getTime() + i * 86_400_000);',
  '    return {',
  '      weekday: WEEKDAYS[(day.getDay() + 6) % 7],',
  '      min: 11 + ((city.length + i) % 4),',
  '      max: 19 + ((city.length * 2 + i) % 6),',
  '      rainChance: ((city.length + i * 3) % 5) * 20,',
  '    };',
  '  });',
);

const FIVE_DAY_COMPONENT = lines(
  "import { fiveDay } from '../forecast';",
  '',
  'export const FiveDay = (props: { city: string }) => (',
  '  <ol class="five-day">',
  '    {fiveDay(props.city).map((day) => (',
  '      <li>',
  '        <strong>{day.weekday}</strong>',
  '        <span>{day.min}° / {day.max}°</span>',
  '        <small>{day.rainChance}% rain</small>',
  '      </li>',
  '    ))}',
  '  </ol>',
  ');',
);

const FIVE_DAY_TEST = lines(
  "import { fiveDay } from '../src/forecast';",
  '',
  "test('returns five days starting today', () => {",
  "  const days = fiveDay('Sydney', new Date('2026-09-21T12:00:00Z'));",
  '  expect(days).toHaveLength(5);',
  "  expect(days[0].weekday).toBe('Mon');",
  '});',
  '',
  "test('min is never above max', () => {",
  "  for (const day of fiveDay('Oslo')) expect(day.min).toBeLessThanOrEqual(day.max);",
  '});',
);

const CODEX_FORECAST = lines(
  FORECAST_SOURCE.trimEnd(),
  '',
  "const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];",
  '',
  'export const fiveDay = (city: string) =>',
  '  WEEKDAYS.slice(0, 5).map((label, i) => ({',
  '    label,',
  '    min: 12 + i,',
  '    max: 20 + i,',
  '    summary: forecast(city),',
  '  }));',
);

const CODEX_COMPONENT = lines(
  "import { fiveDay } from '../forecast';",
  '',
  'export const FiveDay = (props: { city: string }) => (',
  '  <ul>',
  '    {fiveDay(props.city).map((d) => (',
  '      <li>{d.label} {d.min}-{d.max}°C</li>',
  '    ))}',
  '  </ul>',
  ');',
);

// A long, over-engineered take: one big file with its own date formatting.
const GEMINI_VIEW = lines(
  "import { forecast } from '../forecast';",
  '',
  "const formatter = new Intl.DateTimeFormat('en', { weekday: 'short' });",
  '',
  'type Day = { date: Date; label: string; min: number; max: number; icon: string };',
  '',
  'const buildDays = (city: string): Day[] => {',
  '  const today = new Date();',
  '  const days: Day[] = [];',
  '  for (let i = 0; i < 5; i += 1) {',
  '    const date = new Date(today);',
  '    date.setDate(today.getDate() + i);',
  '    days.push({',
  '      date,',
  '      label: formatter.format(date),',
  '      min: 10 + i,',
  '      max: 18 + i,',
  "      icon: forecast(city).includes('Sunny') ? 'sun' : 'cloud',",
  '    });',
  '  }',
  '  return days;',
  '};',
  '',
  'export const FiveDayView = (props: { city: string }) => (',
  '  <section class="five-day">',
  '    <h2>Next 5 days in {props.city}</h2>',
  '    {buildDays(props.city).map((day) => (',
  '      <article>',
  '        <h3>{day.label}</h3>',
  '        <img src={`/icons/${day.icon}.svg`} alt="" />',
  '        <p>{day.min}° – {day.max}°</p>',
  '      </article>',
  '    ))}',
  '  </section>',
  ');',
);

type Contestant = {
  name: string;
  command: string;
  slug: string;
  timeMs: number;
  rating: number;
  files: Record<string, string>;
  output: string;
};

const CONTESTANTS: Contestant[] = [
  {
    name: 'Claude Code',
    command: 'claude {prompt}',
    slug: 'claude-code',
    timeMs: 41_000,
    rating: 5,
    files: {
      'src/forecast.ts': FORECAST_TYPES,
      'src/components/FiveDay.tsx': FIVE_DAY_COMPONENT,
      'test/forecast.test.ts': FIVE_DAY_TEST,
    },
    output:
      'Added fiveDay() with weekday labels and min/max,\nrendered by a new FiveDay component.\n\n✓ 20 tests passed\n[Process exited]',
  },
  {
    name: 'Codex',
    command: 'codex {prompt}',
    slug: 'codex',
    timeMs: 58_000,
    rating: 4,
    files: { 'src/forecast.ts': CODEX_FORECAST, 'src/components/FiveDay.tsx': CODEX_COMPONENT },
    output: 'Added fiveDay() and a FiveDay list.\nNo tests added.\n[Process exited]',
  },
  {
    name: 'Gemini CLI',
    command: 'gemini -i {prompt}',
    slug: 'gemini',
    timeMs: 94_000,
    rating: 3,
    files: { 'src/components/FiveDayView.tsx': GEMINI_VIEW },
    output: 'Created FiveDayView with its own date handling.\n[Process exited]',
  },
];

/** Creates the three contestants' worktrees in `repo` and saves the match as history. */
export const seedArenaMatch = (repo: string, userDataDir: string): void => {
  const competitors = CONTESTANTS.map((c) => {
    const branchName = `arena/${c.slug}-7f3a`;
    const worktreePath = path.join(repo, '.worktrees', branchName);
    git(repo, ['worktree', 'add', '-q', '-b', branchName, worktreePath, 'main']);
    writeFiles(worktreePath, c.files);
    commit(worktreePath, `feat: five-day forecast (${c.name})`);
    return {
      name: c.name,
      command: c.command,
      timeMs: c.timeMs,
      exitCode: 0,
      rating: c.rating,
      worktreePath,
      branchName,
      merged: false,
      terminalOutput: c.output,
    };
  });
  const match = {
    id: 'demo-match',
    date: new Date().toISOString(),
    prompt: ARENA_PROMPT,
    cwd: repo,
    competitors,
  };
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(userDataDir, 'arena-history.json'), JSON.stringify([match]));
};
