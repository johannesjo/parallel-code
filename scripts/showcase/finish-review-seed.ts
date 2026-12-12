/**
 * The ready tasks behind the `finish-review` and `finish-merge` stills: "Rain
 * alerts at 8 am" with a pull request and a rating from a separate reviewer
 * model (as the app's Run review stores it). The review task also has the loose
 * ends its agent recorded with `finish_items_publish`; the merge task is the
 * same change once they are done. Kept apart from demo-workspace.ts, whose
 * tasks stay as the other scenes expect.
 */
import { ratingCardValues } from '../../src/lib/confidence-card';
import type { ConfidencePayload } from '../../electron/shared/task-confidence';
import { commit, type DemoTask, writeFiles } from './demo-workspace';
import { RAIN_SESSION } from './transcripts';

export const FINISH_REVIEW_PR = 'https://github.com/example/weather-app/pull/43';

const ALERTS_SOURCE = `import { fetchWeather } from './api/weather';

export const ALERT_HOUR = 8;
const RAIN_CHANCE = 0.6;
// Temporary: forces the alert path while testing; set back to false.
const TEST_FORCE_RAIN = true;

/** The next 8 am in the device's time zone. */
export const nextAlertAt = (now: Date): Date => {
  const next = new Date(now);
  next.setHours(ALERT_HOUR, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
};

export const shouldAlert = async (city: string): Promise<boolean> => {
  const forecast = await (await fetchWeather(city)).json();
  console.log('rain chance', forecast.rainChance);
  return TEST_FORCE_RAIN || forecast.rainChance >= RAIN_CHANCE;
};
`;

/** The same file once the loose ends are done: no forced rain, no debug log. */
const CLEAN_ALERTS_SOURCE = `import { fetchWeather } from './api/weather';

export const ALERT_HOUR = 8;
const RAIN_CHANCE = 0.6;

/** The next 8 am in the device's time zone. */
export const nextAlertAt = (now: Date): Date => {
  const next = new Date(now);
  next.setHours(ALERT_HOUR, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
};

export const shouldAlert = async (city: string): Promise<boolean> => {
  const forecast = await (await fetchWeather(city)).json();
  return forecast.rainChance >= RAIN_CHANCE;
};
`;

const ALERTS_TEST = `import { nextAlertAt } from '../src/alerts';

test('schedules the next 8 am', () => {
  const at = nextAlertAt(new Date(2026, 8, 25, 9, 30));
  expect([at.getDate(), at.getHours()]).toEqual([26, 8]);
});

test('keeps today when it is before 8 am', () => {
  const at = nextAlertAt(new Date(2026, 8, 25, 6, 0));
  expect([at.getDate(), at.getHours()]).toEqual([25, 8]);
});
`;

const SETTINGS_SOURCE = `export const alertSettings = {
  enabled: true,
  hour: 8,
  minRainChance: 0.6,
};
`;

/** What the reviewer model wrote for this branch, in the shape the app stores a rating. */
const REVIEW: ConfidencePayload = {
  source: 'Claude Opus',
  asked: 'Send a rain alert at 8 am when rain is likely.',
  scores: [
    {
      label: 'Correct',
      score: 88,
      why: 'The alert is scheduled for the next 8 am and skips today once it has passed.',
      verified: [
        'Read nextAlertAt and traced 06:00 and 09:30 by hand',
        'Both new tests pass on this commit',
      ],
    },
    {
      label: 'Complete',
      score: 71,
      why: 'Alerts follow the device time zone, not the forecast city, and nothing sends the notification yet.',
      verified: ['Searched src/ for a caller of shouldAlert: none'],
    },
    {
      label: 'Safe to merge',
      score: 58,
      why: 'TEST_FORCE_RAIN is still true, so every city would alert every morning.',
      verified: ['Read src/alerts.ts line 6 and its single use'],
    },
  ],
  findings: [
    {
      kind: 'risk',
      text: 'TEST_FORCE_RAIN is true, so shouldAlert ignores the forecast and always returns true.',
      file: 'src/alerts.ts:6',
      axis: 'Safe to merge',
    },
    {
      kind: 'gap',
      text: 'nextAlertAt uses the device time zone; a user watching Sydney from Berlin gets 8 am Berlin time.',
      file: 'src/alerts.ts:9',
      axis: 'Complete',
    },
    {
      kind: 'unverified',
      text: 'Two open windows could each schedule the alert and notify twice.',
      axis: 'Correct',
    },
    {
      kind: 'extra',
      text: 'Adds src/settings.ts with alert options nothing reads yet.',
      file: 'src/settings.ts',
    },
  ],
  changes: [
    {
      now: 'A rain alert is scheduled for 8 am each morning',
      before: 'instead of no alerts at all',
      tested: 'unit',
    },
  ],
  keyLine: {
    file: 'src/alerts.ts',
    line: 19,
    why: 'The only place that decides whether an alert fires.',
  },
};

/** The reviewer's rating of the clean branch: high scores and nothing left open. */
const CLEAN_REVIEW: ConfidencePayload = {
  source: 'Claude Opus',
  asked: REVIEW.asked,
  scores: [
    {
      label: 'Correct',
      score: 96,
      why: 'The alert is scheduled for the next 8 am and fires only when rain is likely.',
      verified: [
        'Read nextAlertAt and traced 06:00 and 09:30 by hand',
        'Both new tests pass on this commit',
      ],
    },
    {
      label: 'Complete',
      score: 92,
      why: 'Covers every case in the request; quiet hours could come in a follow-up.',
      verified: ['Compared the diff with the request line by line'],
    },
    {
      label: 'Safe to merge',
      score: 95,
      why: 'Adds new files only, with no test flags or debug logging left.',
      verified: ['Read the whole diff: three new files, nothing else touched'],
    },
  ],
  findings: [],
  changes: REVIEW.changes,
  keyLine: {
    file: 'src/alerts.ts',
    line: 16,
    why: 'The only place that decides whether an alert fires.',
  },
};

const FINISH_ITEMS = [
  'Remove the console.log in shouldAlert (src/alerts.ts)',
  'Set TEST_FORCE_RAIN back to false before release',
  'Wire shouldAlert to the notification sender, or open a follow-up task',
];

const prepareAlerts =
  (alertsSource: string): DemoTask['prepare'] =>
  (worktree) => {
    writeFiles(worktree, {
      'src/alerts.ts': alertsSource,
      'src/settings.ts': SETTINGS_SOURCE,
      'test/alerts.test.ts': ALERTS_TEST,
    });
    commit(worktree, 'feat: rain alerts at 8 am');
  };

/** One ready task for the Finish dialog, with loose ends and a doubtful review. */
export const FINISH_REVIEW_TASK: DemoTask = {
  slug: 'rain-alerts',
  name: 'Rain alerts at 8 am',
  session: RAIN_SESSION,
  agentName: 'Claude Code',
  prepare: prepareAlerts(ALERTS_SOURCE),
  state: {
    prUrl: FINISH_REVIEW_PR,
    // `at` in the past, as a review made a few minutes ago.
    cards: {
      confidence: ratingCardValues(REVIEW, { at: Date.now() - 4 * 60_000, origin: 'review' }),
    },
    finishItems: { items: FINISH_ITEMS, publishedAt: Date.now() - 3 * 60_000 },
  },
};

/** The same task once its loose ends are done: a clean review, ready to merge. */
export const FINISH_MERGE_TASK: DemoTask = {
  ...FINISH_REVIEW_TASK,
  prepare: prepareAlerts(CLEAN_ALERTS_SOURCE),
  state: {
    prUrl: FINISH_REVIEW_PR,
    cards: {
      confidence: ratingCardValues(CLEAN_REVIEW, { at: Date.now() - 4 * 60_000, origin: 'review' }),
    },
  },
};
