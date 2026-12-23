import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { RecentMessages, showRecentMessages } from './RecentMessages';
import { messageTime } from './chat/chat-time';

let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <RecentMessages />, host);
});

afterEach(() => {
  closeButton()?.click();
  dispose?.();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const closeButton = () =>
  document.querySelector<HTMLButtonElement>('[aria-label="Close recent messages"]');
const rows = () => [...document.querySelectorAll<HTMLElement>('.recent-messages li')];

// First, as the messages of the tests below stay in the list.
it('says so when there are no messages', () => {
  showRecentMessages();
  expect(dialog()?.textContent).toContain('No messages yet.');
  expect(rows()).toEqual([]);
});

it('lists the last messages newest first, with when they came and which failed', () => {
  // The app stays open for days, so a time alone would not say when.
  const yesterday = new Date(2026, 5, 1, 9, 30);
  vi.setSystemTime(yesterday);
  showNotification('Push failed', { tone: 'error' });
  const now = new Date(2026, 5, 2, 14, 5);
  vi.setSystemTime(now);
  showNotification('Copied');
  showRecentMessages();

  expect(rows().map((row) => row.querySelector('p')?.textContent)).toEqual([
    'Copied',
    'Push failed',
  ]);
  expect(rows().map((row) => row.querySelector('time')?.textContent)).toEqual([
    messageTime(now.getTime()),
    messageTime(yesterday.getTime()),
  ]);
  expect(rows().map((row) => row.querySelector('[aria-label="Error"]') !== null)).toEqual([
    false,
    true,
  ]);
  // The list has the message that was up.
  expect(store.notification).toBeNull();
});

it('offers a message’s button while it still does something, and closes before it runs', () => {
  const [open, setOpen] = createSignal(true);
  const run = vi.fn(() => expect(dialog()).toBeNull());
  showNotification('Started “Docs”', { action: { label: 'Open', run, available: open } });
  showRecentMessages();
  const button = () => rows()[0].querySelector('button');

  setOpen(false);
  expect(button()).toBeNull();
  setOpen(true);
  button()?.click();
  vi.advanceTimersByTime(100);
  expect(run).toHaveBeenCalledOnce();
});
