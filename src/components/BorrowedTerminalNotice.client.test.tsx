import { render } from 'solid-js/web';
import { afterEach, expect, it } from 'vitest';
import { setStore, store } from '../store/core';
import { borrowTaskTerminal, registerTaskTerminal } from '../lib/task-terminal-host';
import { closeRail, isRailOpen, setRailTab } from '../documents/workspace-ui';
import { BorrowedTerminalNotice } from './BorrowedTerminalNotice';

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore({ projects: [], activeDocumentProjectId: null });
});

it('takes the terminal back and closes the side panel, so it is not borrowed again', () => {
  setStore({
    projects: [
      { id: 'docs', name: 'Doc', path: '/p', color: '', kind: 'document', documentPath: 'a.md' },
    ],
    activeDocumentProjectId: 'docs',
  });
  const home = document.createElement('div');
  const element = document.createElement('div');
  home.append(element);
  const unregister = registerTaskTerminal('t1', element, home);
  const borrower = document.createElement('div');
  borrowTaskTerminal('t1', borrower, 'notes.md');
  setRailTab('terminal');
  expect(isRailOpen()).toBe(true);

  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <BorrowedTerminalNotice taskId="t1" />, host);
  host.querySelector('button')?.click();

  expect(home.contains(element)).toBe(true);
  expect(isRailOpen()).toBe(false);
  expect(store.projects[0].documentPanelCollapsed).toBe(true);
  unregister();
  closeRail();
});
