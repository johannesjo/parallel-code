import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));

import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { getLocalDateKey } from '../lib/date';
import { setStore, store } from '../store/core';
import { IdeaIcon } from './icons';
import { SidebarFooter } from './SidebarFooter';

const disposers: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockClear();
  // happy-dom lays nothing out; the tip needs its anchor to have a box.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(20, 600, 200, 24),
  );
  setStore('featureHintsEnabled', true);
  setStore('seenFeatureHints', []);
  setStore('showSidebarProgress', true);
  setStore('completedTaskDate', getLocalDateKey());
});

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.runAllTimers();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mountWithMergesToday(count: number): void {
  setStore('completedTaskCount', count);
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <SidebarFooter />, host));
  // The tip waits a moment once it could show.
  vi.advanceTimersByTime(650);
}

const starTip = () =>
  [...document.querySelectorAll<HTMLElement>('[role="note"]')].find((n) =>
    n.textContent?.includes('Star on GitHub'),
  );
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label);
const named = (label: string) =>
  document.querySelector<HTMLElement>(`button[aria-label="${label}"]`);

describe('SidebarFooter entries', () => {
  afterEach(() => setStore('remoteAccess', { enabled: false, connectedClients: 0 }));

  const names = () =>
    [...document.querySelectorAll('.sidebar-footer-row button')].map((entry) =>
      entry.getAttribute('aria-label'),
    );

  it('are icons that name themselves, and what was merged today', () => {
    mountWithMergesToday(2);
    expect(names()).toEqual(['Connect phone', 'Thinking', 'Help']);
    expect(document.querySelector('.sidebar-footer-stat')?.textContent).toBe('2 merged today');
  });

  it('say that a phone is connected', () => {
    setStore('remoteAccess', { enabled: true, connectedClients: 1 });
    mountWithMergesToday(0);
    expect(names()[0]).toBe('Connect phone: connected');
    expect(document.querySelector('.sidebar-footer-stat')).toBeNull();
  });
});

describe('SidebarFooter star request', () => {
  it('waits for the third merge of the day', () => {
    mountWithMergesToday(2);
    expect(starTip()).toBeUndefined();
  });

  it('asks once after three merges today and opens the repository when taken', () => {
    mountWithMergesToday(3);
    expect(starTip()?.textContent).toContain('A productive day');

    button('Star on GitHub')?.click();
    expect(invoke).toHaveBeenCalledWith(IPC.ShellOpenExternal, {
      url: 'https://github.com/johannesjo/parallel-code',
    });
    expect(store.seenFeatureHints).toEqual(['github-star']);
    expect(starTip()).toBeUndefined();
  });

  it('never asks again once declined', () => {
    mountWithMergesToday(3);
    button('No thanks')?.click();
    expect(store.seenFeatureHints).toEqual(['github-star']);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ShellOpenExternal, expect.anything());
    expect(starTip()).toBeUndefined();
  });
});

describe('SidebarFooter help', () => {
  const choose = (label: string) => {
    named('Help')?.click();
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes(label))
      ?.click();
  };

  it('opens the contribute dialog', () => {
    mountWithMergesToday(0);
    choose('Contribute');
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe(
      'Contribute to Parallel Code',
    );
  });

  it('opens the keyboard shortcuts', () => {
    mountWithMergesToday(0);
    choose('Keyboard shortcuts');
    expect(store.showHelpDialog).toBe(true);
    setStore('showHelpDialog', false);
  });
});

it('marks Thinking with an icon of its own, not the light bulb of an idea', () => {
  mountWithMergesToday(0);
  const host = document.createElement('div');
  disposers.push(render(() => <IdeaIcon />, host));
  expect(host.innerHTML).toContain('<path');
  expect(named('Thinking')?.querySelector('svg')?.innerHTML).not.toBe(
    host.querySelector('svg')?.innerHTML,
  );
});
