/**
 * A second small project for the Visualizations scene, added to a seeded
 * `board: true` profile while the app is not running. Star map and Village then
 * show two suns and two hamlets instead of one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { commit, git } from './demo-workspace';

type Task = Record<string, unknown>;

type ApiTask = {
  slug: string;
  name: string;
  /** The board task whose agent, transcript and state this one copies. */
  like: string;
  /** Written and committed in the worktree, for a task that reads as done. */
  commitFile?: [file: string, content: string];
};

const API_TASKS: ApiTask[] = [
  { slug: 'api-rate-limit', name: 'Rate-limit the forecast endpoint', like: 'task-air-quality' },
  { slug: 'api-key-header', name: 'Require an API key header', like: 'task-units-toggle' },
  { slug: 'api-upstream-cache', name: 'Cache upstream responses', like: 'task-offline-cache' },
  {
    slug: 'api-openapi',
    name: 'Write the OpenAPI spec',
    like: 'task-rain-alerts',
    commitFile: ['openapi.yaml', 'openapi: 3.1.0\ninfo:\n  title: Weather API\n'],
  },
];

const cloneTask = (source: Task, task: ApiTask, repo: string): [string, Task] => {
  const branchName = `task/${task.slug}`;
  const worktreePath = path.join(repo, '.worktrees', branchName);
  git(repo, ['worktree', 'add', '-q', '-b', branchName, worktreePath, 'main']);
  if (task.commitFile) {
    const [file, content] = task.commitFile;
    fs.writeFileSync(path.join(worktreePath, file), content);
    commit(worktreePath, `feat: ${task.name}`);
  }
  const agentId = `agent-${task.slug}`;
  const id = `task-${task.slug}`;
  return [
    id,
    {
      ...source,
      id,
      name: task.name,
      projectId: 'api',
      branchName,
      worktreePath,
      agentIds: [agentId],
      selectedAgentId: agentId,
      promptedAgentIds: [agentId],
      promptHistory: [{ text: source.lastPrompt, agentId }],
    },
  ];
};

/** Adds the `weather-api` project and its tasks to the saved state at `statePath`. */
export const addSecondProject = (statePath: string, dir: string): void => {
  const repo = path.join(dir, 'weather-api');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'README.md'), '# Weather API\n');
  git(repo, ['init', '-q', '-b', 'main']);
  commit(repo, 'init');
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '.worktrees/\n.claude/\n');

  const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>;
  const tasks = state.tasks as Record<string, Task>;
  const added = API_TASKS.map((task) => cloneTask(tasks[task.like], task, repo));
  state.projects = [
    ...(state.projects as unknown[]),
    { id: 'api', name: 'weather-api', path: repo, color: 'hsl(30, 80%, 70%)' },
  ];
  Object.assign(tasks, Object.fromEntries(added));
  state.taskOrder = [...(state.taskOrder as string[]), ...added.map(([id]) => id)];
  fs.writeFileSync(statePath, JSON.stringify(state));
};
