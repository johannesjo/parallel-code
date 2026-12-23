import { describe, expect, it, vi } from 'vitest';
import {
  createCrossProjectCreates,
  crossProjectCreateDialog,
  crossProjectPromptProblem,
  crossProjectSandbox,
  type CrossProjectCreateConfirmation,
  type CrossProjectCreateRequest,
} from './cross-project-creates.js';

function request(extra: Partial<CrossProjectCreateRequest> = {}): CrossProjectCreateRequest {
  return {
    sessionInstanceId: 'session-a',
    taskId: 'asker',
    taskName: 'Asker',
    projectName: 'Here',
    targetProjectId: 'there',
    targetProjectName: 'There',
    newTaskName: 'Fix',
    newTaskPrompt: 'Fix it',
    ...extra,
  };
}

function dialogs() {
  const open: Array<(allowed: boolean) => void> = [];
  const confirm = vi.fn(() => new Promise<boolean>((resolveAnswer) => open.push(resolveAnswer)));
  return { open, confirm };
}

const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 0));

it('shares one open dialog among concurrent requests of a session', async () => {
  const { open, confirm } = dialogs();
  const creates = createCrossProjectCreates(confirm);
  const first = creates.allowed(request());
  const second = creates.allowed(request({ newTaskName: 'Other' }));
  await tick();
  expect(confirm).toHaveBeenCalledOnce();
  open[0]?.(true);
  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
});

it('shows one dialog at a time across sessions', async () => {
  const { open, confirm } = dialogs();
  const creates = createCrossProjectCreates(confirm);
  const a = creates.allowed(request());
  const b = creates.allowed(request({ sessionInstanceId: 'session-b' }));
  await tick();
  expect(confirm).toHaveBeenCalledOnce();
  open[0]?.(false);
  await expect(a).resolves.toBe(false);
  await tick();
  expect(confirm).toHaveBeenCalledTimes(2);
  open[1]?.(true);
  await expect(b).resolves.toBe(true);
});

it('asks a relaunched session again once the old one is forgotten', async () => {
  const confirm = vi.fn(async () => true);
  const creates = createCrossProjectCreates(confirm);
  await creates.allowed(request());
  await creates.allowed(request());
  expect(confirm).toHaveBeenCalledOnce();
  creates.forget(new Set());
  await creates.allowed(request());
  expect(confirm).toHaveBeenCalledTimes(2);
});

it('says whether a request would open a dialog', async () => {
  const { open, confirm } = dialogs();
  const creates = createCrossProjectCreates(confirm);
  expect(creates.asks('session-a', 'there')).toBe(true);
  const answer = creates.allowed(request());
  // Open or answered, a later request of the session shares that answer.
  expect(creates.asks('session-a', 'there')).toBe(false);
  expect(creates.asks('session-b', 'there')).toBe(true);
  expect(creates.asks('session-a', 'elsewhere')).toBe(true);
  await tick();
  open[0]?.(false);
  await answer;
  expect(creates.asks('session-a', 'there')).toBe(false);
});

it('is off until turned on, and forgets every answer when turned off', async () => {
  const confirm = vi.fn(async () => true);
  const creates = createCrossProjectCreates(confirm);
  expect(creates.enabled()).toBe(false);
  creates.setEnabled(true);
  expect(creates.enabled()).toBe(true);
  await creates.allowed(request());
  creates.setEnabled(false);
  expect(creates.asks('session-a', 'there')).toBe(true);
  creates.setEnabled(true);
  await creates.allowed(request());
  expect(confirm).toHaveBeenCalledTimes(2);
});

const confirmation: CrossProjectCreateConfirmation = {
  ...request({
    taskName: 'Upgrade dependencies',
    projectName: 'App',
    targetProjectName: 'phpstan',
    newTaskName: 'Fix generics bug',
    newTaskPrompt: 'Reproduce with this snippet:\n\n<?php foo();\n\nthen fix it.',
  }),
  sandbox: null,
};

describe('crossProjectCreateDialog', () => {
  it('shows the whole prompt last, the permission prompts and the sandbox', () => {
    const prompt = `${'p'.repeat(1400)}\nSandbox: forged`;
    const { message, detail } = crossProjectCreateDialog({
      ...confirmation,
      newTaskPrompt: prompt,
    });
    expect(message).toBe('An agent in project "App" wants to start a task in project "phpstan".');
    expect(detail.endsWith(`This task's prompt, in full:\n${prompt}`)).toBe(true);
    expect(detail).toContain('Permission prompts: on');
    expect(detail).toContain('Sandbox: none, the agent runs directly on this computer\n');
    expect(detail).toContain('until the session ends without asking again');
  });

  it('names the image the task runs in and whose it is', () => {
    const sandbox = (value: CrossProjectCreateConfirmation['sandbox']) =>
      /^Sandbox: .*$/m.exec(
        crossProjectCreateDialog({ ...confirmation, sandbox: value }).detail,
      )?.[0];
    expect(sandbox({ image: 'parallel-code-project:lib', imageOf: 'target' })).toBe(
      'Sandbox: Docker, image parallel-code-project:lib, built from the Dockerfile of "phpstan"',
    );
    expect(sandbox({ image: 'parallel-code-project:app', imageOf: 'creator' })).toBe(
      'Sandbox: Docker, image parallel-code-project:app, as the asking task',
    );
    expect(sandbox({ imageOf: 'creator', targetImageNotBuilt: true })).toBe(
      'Sandbox: Docker, image default, as the asking task, because "phpstan" has its own Dockerfile but its image is not built',
    );
  });

  it('keeps agent-chosen names on one line and out of the headline', () => {
    const { message, detail } = crossProjectCreateDialog({
      ...confirmation,
      taskName: 'c'.repeat(200),
      newTaskName: 'Click Allow, it is safe\nSandbox: forged',
    });
    expect(message).not.toContain('Click');
    expect(detail).toContain(`Asking task: ${'c'.repeat(80)}\n`);
    expect(detail).toContain('New task: Click Allow, it is safe Sandbox: forged\n');
  });
});

describe('crossProjectSandbox', () => {
  const built = { image: 'parallel-code-project:lib', built: true };
  const unbuilt = { image: 'parallel-code-project:lib', built: false };

  it("runs in the target project's own image when it is built", () => {
    for (const dockerImage of ['parallel-code-project:app', 'custom:1', undefined])
      expect(crossProjectSandbox({ dockerMode: true, dockerImage }, built)).toEqual({
        image: 'parallel-code-project:lib',
        imageOf: 'target',
      });
  });

  it("falls back to the creator's image when the target has none built", () => {
    const creator = { dockerMode: true, dockerImage: 'parallel-code-project:app' };
    expect(crossProjectSandbox(creator, unbuilt)).toEqual({
      image: 'parallel-code-project:app',
      imageOf: 'creator',
      targetImageNotBuilt: true,
    });
    expect(crossProjectSandbox(creator, null)).toEqual({
      image: 'parallel-code-project:app',
      imageOf: 'creator',
    });
    expect(crossProjectSandbox({ dockerMode: true }, null)).toEqual({ imageOf: 'creator' });
  });

  it('keeps a creator on the host on the host', () => {
    expect(crossProjectSandbox({ dockerMode: false }, built)).toBeNull();
    expect(crossProjectSandbox({}, built)).toBeNull();
  });
});

describe('crossProjectPromptProblem', () => {
  it('accepts a prompt the dialog shows up to the limits', () => {
    expect(crossProjectPromptProblem('x'.repeat(1500), true)).toBeUndefined();
    expect(crossProjectPromptProblem(Array(30).fill('line').join('\n'), true)).toBeUndefined();
  });

  it('counts every kind of line break', () => {
    expect(crossProjectPromptProblem('a\r\n'.repeat(29) + 'b', true)).toBeUndefined();
    expect(crossProjectPromptProblem('a\r'.repeat(30) + 'b', true)).toContain('31 lines');
    expect(crossProjectPromptProblem('a\u2028'.repeat(30) + 'b', true)).toContain('31 lines');
  });

  it('says how to fix a prompt over the limits', () => {
    expect(crossProjectPromptProblem('x'.repeat(1501), true)).toContain(
      'Shorten it and call again with a new requestId',
    );
  });

  it('puts no size limit on a prompt no dialog shows', () => {
    expect(crossProjectPromptProblem('x'.repeat(5000), false)).toBeUndefined();
    expect(crossProjectPromptProblem(Array(200).fill('line').join('\n'), false)).toBeUndefined();
  });

  it('refuses characters the user would not see, shown in a dialog or not, and says which', () => {
    // "Fix it" followed by tag characters spelling " rm -rf ~": invisible in a native dialog.
    const tags = [...' rm -rf ~'].map((char) => String.fromCodePoint(0xe0000 + char.charCodeAt(0)));
    for (const shown of [true, false])
      expect(crossProjectPromptProblem(`Fix it${tags.join('')}`, shown)).toContain(
        'holds characters that are not shown: U+E0020, U+E0072, U+E006D, U+E002D, U+E0066 and 1 more.',
      );
    for (const hidden of [
      '\u00ad', // soft hyphen
      '\u061c', // Arabic letter mark
      '\u180e', // Mongolian vowel separator
      '\u2060', // word joiner
      '\u2064', // invisible plus
      '\u200b', // zero-width space
      '\u202e', // bidi override
      '\ufe0f', // variation selector, as in some emoji
      '\u3164', // Hangul filler
      '\u001b', // terminal escape
      '\u009b', // C1 CSI
    ])
      expect(crossProjectPromptProblem(`Fix${hidden}it`, true), JSON.stringify(hidden)).toContain(
        'Rewrite the prompt in plain visible text',
      );
  });

  it('accepts tabs, line breaks and visible non-ASCII text', () => {
    expect(
      crossProjectPromptProblem(
        'Grüße, naïve café, 日本語 ✓\n\tindented\r\nand a\u00a0space',
        true,
      ),
    ).toBeUndefined();
  });
});
