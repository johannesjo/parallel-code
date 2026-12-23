import { createRoot, createSignal } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createFocusWhenReady } from './focus-when-ready';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve));
const disposers: (() => void)[] = [];

function view() {
  const [ready, setReady] = createSignal(false);
  const focus = vi.fn();
  const request = createRoot((dispose) => {
    disposers.push(dispose);
    return createFocusWhenReady(ready, focus);
  });
  return { setReady, focus, request, dispose: disposers[disposers.length - 1] };
}

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
});

it('focuses at once when ready, and never unasked', async () => {
  const chat = view();
  chat.setReady(true);
  await settle();
  expect(chat.focus).not.toHaveBeenCalled();
  chat.request();
  expect(chat.focus).toHaveBeenCalledTimes(1);
});

it('serves an early request once, when the view gets ready', async () => {
  const chat = view();
  chat.request();
  expect(chat.focus).not.toHaveBeenCalled();
  chat.setReady(true);
  await settle();
  expect(chat.focus).toHaveBeenCalledTimes(1);
  chat.setReady(false);
  chat.setReady(true);
  await settle();
  expect(chat.focus).toHaveBeenCalledTimes(1);
});

it('drops the request when the user has moved focus elsewhere', async () => {
  const chat = view();
  chat.request();
  const field = document.createElement('input');
  document.body.append(field);
  field.focus();
  chat.setReady(true);
  await settle();
  expect(chat.focus).not.toHaveBeenCalled();
});

it('serves the request when what held focus was hidden by the view opening', async () => {
  const terminal = document.createElement('textarea');
  document.body.append(terminal);
  terminal.focus();
  const chat = view();
  chat.request();
  terminal.blur(); // What browsers do to a field that is hidden or removed.
  chat.setReady(true);
  await settle();
  expect(chat.focus).toHaveBeenCalledTimes(1);
});

it('serves only the latest of two views still loading', async () => {
  const first = view();
  const second = view();
  first.request();
  second.request();
  first.setReady(true);
  second.setReady(true);
  await settle();
  expect(first.focus).not.toHaveBeenCalled();
  expect(second.focus).toHaveBeenCalledTimes(1);
});

it('keeps another view waiting when an older one closes', async () => {
  const first = view();
  const second = view();
  first.request();
  second.request();
  first.dispose();
  second.setReady(true);
  await settle();
  expect(second.focus).toHaveBeenCalledTimes(1);
});

it('keeps waiting when the view stops being ready again at once', async () => {
  const chat = view();
  chat.setReady(true);
  chat.setReady(false);
  chat.request();
  await settle();
  expect(chat.focus).not.toHaveBeenCalled();
  chat.setReady(true);
  await settle();
  expect(chat.focus).toHaveBeenCalledTimes(1);
});
