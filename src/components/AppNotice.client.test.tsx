import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openImageLightbox } from '../lib/lightbox';
import { store } from '../store/core';
import {
  NOTIFICATION_DEFAULT_MS,
  NOTIFICATION_ERROR_MS,
  clearTimedNotifications,
  showNotification,
} from '../store/notification';
import { AppNotice } from './AppNotice';

let dispose: (() => void) | undefined;
const onShowRecent = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  // Where the user is while a notice comes and goes.
  document.body.append(host, document.createElement('textarea'));
  dispose = render(() => <AppNotice onShowRecent={onShowRecent} />, host);
});

afterEach(() => {
  clearTimedNotifications();
  dispose?.();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const notice = () => document.querySelector<HTMLElement>('.app-notice');
const field = () => document.querySelector('textarea');
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.app-notice button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  );
const pointer = (type: 'pointerenter' | 'pointermove' | 'pointerleave') =>
  notice()?.dispatchEvent(new PointerEvent(type, { bubbles: type === 'pointermove' }));

it('reads failures out at once and the rest when it suits, in regions that stay mounted', () => {
  const polite = document.querySelector('[role="status"]');
  const assertive = document.querySelector('[role="alert"]');

  showNotification('Copied');
  expect(polite?.textContent).toContain('Copied');
  expect(polite?.querySelector('[aria-label="Error"]')).toBeNull();
  expect(assertive?.textContent).toBe('');

  showNotification('Push failed', { tone: 'error' });
  expect(assertive?.textContent).toContain('Push failed');
  expect(assertive?.querySelector('[aria-label="Error"]')).not.toBeNull();
  expect(polite?.textContent).toBe('');

  vi.advanceTimersByTime(NOTIFICATION_ERROR_MS);
  expect(notice()).toBeNull();
  expect(polite?.isConnected).toBe(true);
  expect(assertive?.isConnected).toBe(true);
});

it('lies in the body, where no dialog’s backdrop covers it', () => {
  showNotification('Copied');
  expect(document.body.firstElementChild?.contains(notice())).toBe(false);
});

it('leaves an enlarged image open, unless its button opens something behind it', () => {
  const image = () => document.getElementById('lightbox');
  openImageLightbox('data:,', 'Chart');
  showNotification('Copied');
  button('Dismiss')?.click();
  expect(notice()).toBeNull();
  expect(image()).not.toBeNull();

  const run = vi.fn();
  showNotification('Commit failed', { tone: 'error', action: { label: 'Open Finish', run } });
  button('Open Finish')?.click();
  expect(run).toHaveBeenCalledOnce();
  expect(image()).toBeNull();
});

describe('its clock', () => {
  it('stops while the pointer moves over it, not under one that only rests there', () => {
    showNotification('Copied');
    pointer('pointerenter');
    vi.advanceTimersByTime(NOTIFICATION_DEFAULT_MS);
    expect(notice()).toBeNull();

    showNotification('Copied');
    pointer('pointermove');
    vi.advanceTimersByTime(60_000);
    expect(notice()).not.toBeNull();
    pointer('pointerleave');
    vi.advanceTimersByTime(NOTIFICATION_DEFAULT_MS);
    expect(notice()).toBeNull();
  });

  it('stops while it has the keyboard focus', () => {
    showNotification('Push failed', { tone: 'error' });
    button('Dismiss')?.focus();
    vi.advanceTimersByTime(60_000);
    expect(notice()).not.toBeNull();
    field()?.focus();
    vi.advanceTimersByTime(NOTIFICATION_ERROR_MS);
    expect(notice()).toBeNull();
  });
});

describe('dismissing it', () => {
  it('works with a click anywhere on it, which leaves the keyboard where it was', () => {
    field()?.focus();
    showNotification('Copied');
    expect(document.activeElement).toBe(field());
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    notice()?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    notice()?.click();
    expect(notice()).toBeNull();
  });

  it('works from the keyboard, which then goes back to where it was', () => {
    field()?.focus();
    showNotification('Push failed', { tone: 'error' });
    button('Dismiss')?.focus();
    button('Dismiss')?.click();
    expect(notice()).toBeNull();
    expect(document.activeElement).toBe(field());

    showNotification('Push failed', { tone: 'error' });
    button('Dismiss')?.focus();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    button('Dismiss')?.dispatchEvent(escape);
    expect(notice()).toBeNull();
    expect(document.activeElement).toBe(field());
    // Or the same press would also close a dialog behind it.
    expect(escape.defaultPrevented).toBe(true);
  });
});

it('goes before its button runs, so a notice the button raises stays up', () => {
  const run = vi.fn(() => showNotification('Opened'));
  showNotification('The review is ready.', { action: { label: 'Open review', run } });
  button('Open review')?.click();
  expect(run).toHaveBeenCalledOnce();
  expect(store.notification).toBe('Opened');
});

it('points a failure to the ones it cut short', () => {
  showNotification('Push failed', { tone: 'error' });
  expect(button('1 earlier')).toBeUndefined();
  showNotification('Merge failed', { tone: 'error' });
  expect(notice()?.textContent).toContain('Merge failed');
  button('1 earlier')?.click();
  expect(onShowRecent).toHaveBeenCalledOnce();
});
