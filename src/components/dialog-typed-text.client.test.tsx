import type { JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '../lib/ipc';
import { AskCodeCard } from './AskCodeCard';
import { CustomAgentEditor } from './CustomAgentEditor';
import { Dialog } from './Dialog';
import { ProjectBookmarksField } from './ProjectBookmarksField';
import { ProjectRunCommandsField } from './ProjectRunCommandsField';
import { TourAskBar } from './understanding/TourAskBar';
import { TourReworkBar } from './understanding/TourReworkBar';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => new Promise(() => undefined)),
  Channel: class {
    cleanup() {}
  },
}));

const noop = () => undefined;
let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

/** Shows `content` in a dialog; returns a click beside it and what closing it calls. */
function openDialog(content: () => JSX.Element) {
  const onClose = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <Dialog open onClose={onClose}>
        {content()}
      </Dialog>
    ),
    host,
  );
  const clickBeside = () => {
    const overlay = document.querySelector('.dialog-overlay');
    for (const type of ['mousedown', 'mouseup', 'click'])
      overlay?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  };
  return { onClose, clickBeside };
}

function fields(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.dialog-panel input')];
}

function type(field: HTMLInputElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

describe('a click beside a dialog with typed text', () => {
  it.each<[string, () => JSX.Element]>([
    [
      'a question about a tour card',
      () => (
        <TourAskBar
          disabled={false}
          asking={false}
          onAsk={noop}
          onGoDeeper={noop}
          onCancel={noop}
        />
      ),
    ],
    ['how to change a tour', () => <TourReworkBar onSubmit={noop} onCancel={noop} />],
    ['a command bookmark', () => <ProjectBookmarksField bookmarks={[]} onChange={noop} />],
    ['a run command', () => <ProjectRunCommandsField runs={[]} onChange={noop} />],
    ['a custom agent', () => <CustomAgentEditor />],
  ])('keeps it open for %s', (_, content) => {
    const { onClose, clickBeside } = openDialog(content);
    // The agent form opens from a button.
    [...document.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === 'Add custom agent')
      ?.click();
    expect(fields()).not.toHaveLength(0);

    for (const field of fields()) {
      type(field, 'typed');
      clickBeside();
      expect(onClose, field.placeholder).not.toHaveBeenCalled();
      type(field, '');
    }
    clickBeside();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps it open for a question about code, with its answer', () => {
    const { onClose, clickBeside } = openDialog(() => (
      <AskCodeCard
        requestId="q1"
        question="Why?"
        filePath="src/a.ts"
        startLine={1}
        endLine={2}
        selectedText="const a = 1;"
        worktreePath="/wt"
        onDismiss={noop}
      />
    ));
    expect(invoke).toHaveBeenCalled();

    clickBeside();

    expect(onClose).not.toHaveBeenCalled();
  });
});
