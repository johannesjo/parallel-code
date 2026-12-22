// The message behind "Set up this project": Project chat reads the repository
// and proposes what the project is missing. Everything it proposes becomes a card
// the user accepts, changes or dismisses. The app holds it to that: until the next
// message, a task it creates waits as a card whatever the project's settings say
// (`waitsForUser` in `src/store/task-proposals.ts`).

import { describePreset, type ProjectSchedule } from './schedules';

/** The whole opening sentence, by which the app knows the message as its own. */
export const PROJECT_SETUP_HEAD =
  'Set up this project: read it first, then propose what it is missing.';

/** Told the schedules the project already has, because Project chat cannot list them itself. */
export function projectSetupText(
  schedules: readonly Pick<ProjectSchedule, 'name' | 'preset'>[],
): string {
  const existing = schedules.map((s) => `“${s.name}” (${describePreset(s.preset)})`).join(', ');
  return [
    `${PROJECT_SETUP_HEAD} Do not implement anything and do not edit any file.`,
    [
      // Project chat's standing instructions hand investigation to a task, which would only wait.
      'Read it yourself, in this conversation: do not start a task for it. Read enough to understand the project, not every file:',
      '- The project memory (memory_read) and KANBAN.md, so you repeat nothing they hold.',
      '- The README, the agent instructions (AGENTS.md, CLAUDE.md), the scripts and the CI setup.',
      '- The latest commits, and the open issues and pull requests if `gh` works here.',
    ].join('\n'),
    [
      'Then propose only what you can back with what you read. Each proposal is a card I accept, change or dismiss:',
      '- The goal, if the memory has none (memory_propose, kind goal): what the project is for and what matters next.',
      '- At most three standing instructions or decisions a new agent would get wrong and the agent instructions do not mention (memory_propose).',
      '- Two to four first tasks (create_task with propose: true), each small, useful on its own and independent of the others.',
      `- At most two schedules (schedule_propose), only where recurring work is worth what each run costs, such as a look at new issues or failing CI.${existing ? ` The project already has ${existing}.` : ''}`,
    ].join('\n'),
    'Propose fewer rather than weaker ones, and nothing again that still waits for me. If you do not have the tool for one, put it in your reply. If the project says too little to tell what it is for, ask me instead of guessing.',
    'Finish with a short summary: what the project is, what you proposed and why, and what I should decide first. That is the goal and the instructions, because a task reads them as it starts; then the task you would start with.',
  ].join('\n\n');
}
