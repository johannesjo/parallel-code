import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import type { ClaudeLaunchModel } from '../../electron/shared/ask-code-models';
import { invoke } from './ipc';
import { errMessage, warn as logWarn } from './log';

export interface ClaudeLaunch {
  command: string;
  cwd: string;
  model?: string;
  envFile?: string;
  projectId?: string;
}

// Asking the CLI takes about a second, so the last answer shows while a new one is on its way.
const [answers, setAnswers] = createSignal<Record<string, ClaudeLaunchModel>>({});

/**
 * The model and reasoning level Claude Code would run this launch with; undefined
 * until it has said so. Asked again on every mount and change, since the user may
 * have picked another default in the CLI meanwhile.
 */
export function createClaudeLaunchModel(
  launch: Accessor<ClaudeLaunch | undefined>,
): Accessor<ClaudeLaunchModel | undefined> {
  const key = createMemo(() => {
    const current = launch();
    return current && JSON.stringify(current);
  });
  createEffect(
    on(key, (asked) => {
      if (!asked) return;
      let current = true;
      onCleanup(() => (current = false));
      invoke<ClaudeLaunchModel | undefined>(IPC.ReadClaudeLaunchModel, JSON.parse(asked))
        .then((answer) => {
          if (answer) setAnswers((known) => ({ ...known, [asked]: answer }));
        })
        .catch((error: unknown) => {
          // An older CLI, or one that is not installed: the field then says just "Default".
          if (current)
            logWarn('claudeLaunchModel', 'Could not read the default Claude model', {
              error: errMessage(error),
            });
        });
    }),
  );
  const answer = createMemo(() => {
    const asked = key();
    return asked ? answers()[asked] : undefined;
  });
  return answer;
}
