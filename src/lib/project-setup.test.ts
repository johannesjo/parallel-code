import { describe, expect, it } from 'vitest';
import { appMessageLabel } from './project-chat-app-messages';
import { projectSetupText } from './project-setup';

describe('projectSetupText', () => {
  it('asks for proposals of each kind, and for no work', () => {
    const text = projectSetupText([]);
    expect(text).toContain('Do not implement anything and do not edit any file.');
    for (const tool of ['memory_read', 'memory_propose', 'create_task', 'schedule_propose'])
      expect(text).toContain(tool);
    expect(text).not.toContain('The project already has');
  });

  it('takes proposals in the reply from an agent without the app’s tools', () => {
    expect(projectSetupText([])).toContain(
      'If you do not have the tool for one, put it in your reply.',
    );
  });

  // Project chat's standing instructions have it start a task to investigate code.
  it('has Project chat read the project itself, not a task', () => {
    expect(projectSetupText([])).toContain(
      'Read it yourself, in this conversation: do not start a task for it.',
    );
  });

  it('names the schedules the project has, which Project chat cannot list', () => {
    const text = projectSetupText([
      { name: 'Issue triage', preset: { kind: 'daily', time: '09:00' } },
      { name: 'CI watch', preset: { kind: 'every-hours', hours: 2 } },
    ]);
    expect(text).toContain(
      'The project already has “Issue triage” (Every day at 09:00), “CI watch” (Every 2 hours).',
    );
  });

  it('shows in the transcript as one line, also with project memory after it', () => {
    const text = projectSetupText([]);
    expect(appMessageLabel(text)).toBe('Project setup');
    expect(appMessageLabel(`${text}\n\n---\nProject memory`)).toBe('Project setup');
  });
});
