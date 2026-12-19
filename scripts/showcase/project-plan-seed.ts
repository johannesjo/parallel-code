/**
 * Seed for the project-plan scene: the weather-app's KANBAN.md, linked to the
 * demo tasks by branch, and the Project chat conversation beside it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CLAUDE_CODE_AGENT, type DemoChat, writeChatScript, writeChatSession } from './chats';

/** Obsidian Kanban front matter keeps the file valid for that plugin too. */
export const PLAN_MARKDOWN = `---

kanban-plugin: board

---

# Weather app v2

Goal: a forecast people plan their week around, usable offline.

## Backlog

- [ ] Show the air quality index
  Add the AQI next to the temperature for every city.
  - [ ] Fetch AQI from the air-quality API
  - [ ] Colour-code the six AQI bands
  issue: https://github.com/example/weather-app/issues/31
- [ ] Fuzzy city search
  Find "Sydny" when the user means Sydney.
  depends: Add a 5-day forecast view
- [ ] Dark theme contrast pass

## In progress

- [ ] Add a 5-day forecast view
  One row per day with min/max temperature and a rain icon.
  - [x] Forecast helper returns five days
  - [x] FiveDay component renders the list
  - [ ] Min/max temperature per day
  - [ ] Rain icon per day
  branch: \`task/five-day-forecast\`
- [ ] Fix dates a day off in Sydney
  Evening forecasts show the previous day.
  - [x] Reproduce with a failing test
  - [ ] Format days in the city's time zone
  issue: https://github.com/example/weather-app/issues/27
  branch: \`task/sydney-dates\`
- [ ] Cache forecasts offline
  branch: \`task/offline-cache\`

## Review

- [ ] Document local setup
  branch: \`task/readme-setup\`
- [ ] Hourly temperature chart
  branch: \`task/hourly-chart\`

## Done

- [x] Pick a weather API
- [x] Set up CI
- [x] Scaffold the Vite project
`;

/** Session id of Project chat, a UUID because the app resumes it. */
export const PROJECT_CHAT: DemoChat = {
  sessionId: '0b5f6f7e-2d4a-4f47-9a51-5f0c1d7e0a10',
  prompt:
    'Goal: weather app v2. A 5-day forecast, offline use and no wrong dates. Break it into cards and start what is ready.',
  history: [
    { text: 'I’ll read the plan first, then split the goal into cards.' },
    { tool: 'Read', input: { file_path: 'KANBAN.md' }, result: '# Kanban\n\n## Backlog\n' },
    {
      tool: 'Edit',
      input: {
        file_path: 'KANBAN.md',
        old_string: '## Backlog\n',
        new_string:
          '## Backlog\n\n- [ ] Add a 5-day forecast view\n- [ ] Cache forecasts offline\n- [ ] Fix dates a day off in Sydney\n',
      },
      result: 'The file KANBAN.md has been updated.',
    },
    {
      text: 'The plan has 11 cards now, with acceptance criteria on the ones that need them.\n\nStarted as tasks:\n\n- **Add a 5-day forecast view**: two of four criteria met\n- **Fix dates a day off in Sydney**: waiting for your approval of one edit\n- **Cache forecasts offline**: working\n\n**Document local setup** and the **Hourly temperature chart** are ready for review. **Fuzzy city search** waits for the forecast view.',
    },
  ],
};

/** Writes the plan into the repository, and Project chat's session where the app resumes it. */
export const seedProjectPlan = (
  dir: string,
  home: string,
  repo: string,
  tasks: Record<string, unknown>,
): void => {
  fs.writeFileSync(path.join(repo, 'KANBAN.md'), PLAN_MARKDOWN);
  writeChatSession(home, repo, PROJECT_CHAT);
  writeChatScript(dir, PROJECT_CHAT);
  const id = 'kanban-agent-demo';
  tasks[id] = {
    id,
    name: 'weather-app',
    projectId: 'demo',
    branchName: '',
    worktreePath: repo,
    notes: '',
    lastPrompt: PROJECT_CHAT.prompt,
    promptHistory: [{ text: PROJECT_CHAT.prompt, agentId: id }],
    shellCount: 0,
    agentDef: CLAUDE_CODE_AGENT,
    mainAgentView: 'chat',
    claudeChatSessionId: PROJECT_CHAT.sessionId,
    agentIds: [id],
    selectedAgentId: id,
    promptedAgentIds: [id],
    gitIsolation: 'none',
  };
};
