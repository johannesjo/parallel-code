import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from './core';
import {
  NOTIFICATION_DEFAULT_MS,
  NOTIFICATION_ERROR_MS,
  clearNotification,
  clearTimedNotifications,
  earlierFailures,
  holdNotification,
  notificationAction,
  recentNotifications,
  showNotification,
  showProgressNotification,
} from './notification';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  holdNotification('pointer', false);
  holdNotification('focus', false);
  clearTimedNotifications();
  showProgressNotification(null);
  vi.useRealTimers();
});

const action = { label: 'Open review', run: () => {} };
const fail = (message: string) => showNotification(message, { tone: 'error' });
const recentMessages = () => recentNotifications().map((entry) => entry.message);

it('keeps a notice’s button only while that notice shows', () => {
  showProgressNotification('Pushing…');
  showNotification('The review is ready.', { durationMs: 1_000, action });
  expect(notificationAction()).toBe(action);
  vi.advanceTimersByTime(1_000);
  expect(store.notification).toBe('Pushing…');
  expect(notificationAction()).toBeNull();
});

it('drops the button when another notice replaces its notice', () => {
  showNotification('The review is ready.', { action });
  showNotification('Copied.');
  expect(notificationAction()).toBeNull();
});

it('drops the button once it would do nothing any more', () => {
  const [open, setOpen] = createSignal(true);
  showNotification('Started “Docs”', { action: { ...action, available: open } });
  expect(notificationAction()?.label).toBe('Open review');
  setOpen(false);
  expect(notificationAction()).toBeNull();
});

it('keeps a failure up for ten seconds, or for as long as asked', () => {
  fail('Push failed');
  expect(store.notificationTone).toBe('error');
  vi.advanceTimersByTime(NOTIFICATION_ERROR_MS - 1);
  expect(store.notification).toBe('Push failed');
  vi.advanceTimersByTime(1);
  expect(store.notification).toBeNull();
  expect(store.notificationTone).toBeNull();

  showNotification('Push failed', { tone: 'error', durationMs: 20_000 });
  vi.advanceTimersByTime(19_999);
  expect(store.notification).toBe('Push failed');
});

it('leaves out what Electron puts before an error from the main process', () => {
  const error = new Error("Error invoking remote method 'open_in_editor': Error: No such editor");
  fail(`Editor failed: ${error.message}`);
  expect(store.notification).toBe('Editor failed: No such editor');
  fail(String(error));
  expect(store.notification).toBe('No such editor');
});

describe('while someone is on the notice', () => {
  it('stops its clock, and lets it run on afterwards', () => {
    showNotification('Saved');
    vi.advanceTimersByTime(2_000);
    holdNotification('pointer', true);
    vi.advanceTimersByTime(60_000);
    // The pointer leaves, but by now the keyboard is on it.
    holdNotification('focus', true);
    holdNotification('pointer', false);
    vi.advanceTimersByTime(60_000);
    expect(store.notification).toBe('Saved');
    holdNotification('focus', false);
    vi.advanceTimersByTime(999);
    expect(store.notification).toBe('Saved');
    vi.advanceTimersByTime(1);
    expect(store.notification).toBeNull();
  });

  it('keeps what they read, and shows what came in once they leave', () => {
    fail('Push failed');
    holdNotification('pointer', true);
    showNotification('Copied');
    fail('Merge failed');
    expect(store.notification).toBe('Push failed');
    holdNotification('pointer', false);
    expect(store.notification).toBe('Merge failed');
    expect(earlierFailures()).toBe(1);
  });

  it('shows what came in as they dismiss it', () => {
    fail('Push failed');
    holdNotification('pointer', true);
    fail('Merge failed');
    clearNotification();
    expect(store.notification).toBe('Merge failed');
    // They dismissed the first one, so it is not one they missed.
    expect(earlierFailures()).toBe(0);
  });

  it('does not hold the next notice under a pointer that has not moved', () => {
    fail('Push failed');
    showNotification('Copied');
    holdNotification('pointer', true);
    clearNotification();
    expect(store.notification).toBe('Push failed');
    vi.advanceTimersByTime(NOTIFICATION_ERROR_MS);
    expect(store.notification).toBeNull();
  });

  it('still shows a message over ongoing work', () => {
    showProgressNotification('Pushing…');
    holdNotification('pointer', true);
    showNotification('Copied');
    expect(store.notification).toBe('Copied');
    vi.advanceTimersByTime(NOTIFICATION_DEFAULT_MS);
    expect(store.notification).toBe('Pushing…');
  });
});

describe('a failure and other messages', () => {
  it('comes back for the rest of its time after a passing message', () => {
    showNotification('Push failed', { tone: 'error', action });
    vi.advanceTimersByTime(4_000);
    showNotification('Copied', { tone: 'success' });
    expect(store.notification).toBe('Copied');
    expect(store.notificationTone).toBe('success');
    expect(notificationAction()).toBeNull();
    vi.advanceTimersByTime(NOTIFICATION_DEFAULT_MS);
    expect(store.notification).toBe('Push failed');
    expect(store.notificationTone).toBe('error');
    expect(notificationAction()).toBe(action);
    vi.advanceTimersByTime(5_999);
    expect(store.notification).toBe('Push failed');
    vi.advanceTimersByTime(1);
    expect(store.notification).toBeNull();
  });

  it('comes back long enough to be read when it had only a moment left', () => {
    fail('Push failed');
    vi.advanceTimersByTime(NOTIFICATION_ERROR_MS - 100);
    showNotification('Copied');
    vi.advanceTimersByTime(NOTIFICATION_DEFAULT_MS);
    expect(store.notification).toBe('Push failed');
    vi.advanceTimersByTime(NOTIFICATION_DEFAULT_MS - 1);
    expect(store.notification).toBe('Push failed');
    vi.advanceTimersByTime(1);
    expect(store.notification).toBeNull();
  });

  it('gives way to a newer failure, which counts those that were cut short', () => {
    fail('Push failed');
    fail('Merge failed');
    expect(store.notification).toBe('Merge failed');
    expect(earlierFailures()).toBe(1);
    // The same failure again is no other one, and the one on screen is not an earlier one.
    fail('Merge failed');
    expect(earlierFailures()).toBe(1);
    fail('Push failed');
    expect(earlierFailures()).toBe(1);
    vi.advanceTimersByTime(NOTIFICATION_ERROR_MS);
    expect(store.notification).toBeNull();
    expect(earlierFailures()).toBe(0);
  });

  it('does not count a failure that had its time', () => {
    fail('Push failed');
    vi.advanceTimersByTime(NOTIFICATION_ERROR_MS);
    fail('Merge failed');
    expect(earlierFailures()).toBe(0);
  });
});

describe('recent messages', () => {
  it('holds each message once, newest first, with its time and button', () => {
    vi.setSystemTime(new Date(2026, 5, 1, 9, 30));
    fail('Push failed');
    vi.setSystemTime(new Date(2026, 5, 1, 9, 31));
    showNotification('The review is ready.', { action });
    showProgressNotification('Pushing…');
    vi.setSystemTime(new Date(2026, 5, 1, 9, 32));
    fail('Push failed');
    expect(recentNotifications().slice(0, 2)).toMatchObject([
      { message: 'Push failed', tone: 'error', shownAt: new Date(2026, 5, 1, 9, 32).getTime() },
      { message: 'The review is ready.', tone: null, action },
    ]);
    expect(recentMessages().filter((message) => message === 'Push failed')).toHaveLength(1);
    expect(recentMessages()).not.toContain('Pushing…');
  });

  it('keeps the last twenty', () => {
    for (let i = 1; i <= 25; i++) showNotification(`Message ${i}`);
    expect(recentMessages()).toHaveLength(20);
    expect(recentMessages()[0]).toBe('Message 25');
    expect(recentMessages().at(-1)).toBe('Message 6');
  });

  it('takes the notices down for the list, but not ongoing work', () => {
    showProgressNotification('Pushing…');
    fail('Push failed');
    fail('Merge failed');
    showNotification('Copied');
    clearTimedNotifications();
    expect(store.notification).toBe('Pushing…');
    expect(earlierFailures()).toBe(0);
    vi.advanceTimersByTime(NOTIFICATION_ERROR_MS);
    expect(store.notification).toBe('Pushing…');
  });
});
