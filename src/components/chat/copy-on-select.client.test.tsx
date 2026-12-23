import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableCopyOnSelect } from './copy-on-select';

let root: HTMLDivElement;
let message: HTMLParagraphElement;
let composer: HTMLTextAreaElement;
let stop: () => void;
const writeText = vi.fn(async () => undefined);
let selected = '';
let anchor: Node | null = null;

/** happy-dom has no selection model, so drive the text the document reports directly. */
function select(text: string, from: Node | null = message) {
  selected = text;
  anchor = from;
}
function drag(from: Element, to: Element = from) {
  from.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  to.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}

beforeEach(() => {
  selected = '';
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  root = document.createElement('div');
  document.body.append(root);
  vi.spyOn(document, 'getSelection').mockImplementation(
    () => ({ anchorNode: anchor, toString: () => selected }) as Selection,
  );
  message = document.createElement('p');
  message.textContent = 'Hello';
  composer = document.createElement('textarea');
  root.append(message, composer);
  stop = enableCopyOnSelect(root);
});
afterEach(() => {
  stop();
  root.remove();
  vi.restoreAllMocks();
});

describe('copy on select', () => {
  it('copies a finished selection from the log', () => {
    select('npm run check');
    drag(message);
    expect(writeText).toHaveBeenCalledWith('npm run check');
  });

  it.each(['composer', 'sidebar'])('copies a log selection released over the %s', (place) => {
    const sidebar = document.createElement('aside');
    document.body.append(sidebar);
    select('npm run check');
    drag(message, place === 'composer' ? composer : sidebar);
    expect(writeText).toHaveBeenCalledExactlyOnceWith('npm run check');
    sidebar.remove();
  });

  it('copies once per drag, not on later clicks elsewhere', () => {
    select('npm run check');
    drag(message);
    drag(document.body);
    expect(writeText).toHaveBeenCalledOnce();
  });

  it('does not copy on a later click after the selected text was dragged', () => {
    select('npm run check');
    message.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    message.dispatchEvent(new Event('dragstart', { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(writeText).not.toHaveBeenCalled();
  });

  it('ignores a click that selected nothing', () => {
    select('   ');
    drag(message);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('leaves the clipboard alone while selecting inside the composer', () => {
    select('half-written message');
    drag(composer);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('leaves the clipboard alone while selecting in a card of the host', () => {
    const cards = document.createElement('div');
    cards.className = 'chat-cards';
    root.append(cards);
    select('Proposed prompt', cards);
    drag(cards);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('leaves a selection made elsewhere in the app alone', () => {
    const outside = document.createElement('p');
    document.body.append(outside);
    select('terminal text', outside);
    drag(outside, message);
    expect(writeText).not.toHaveBeenCalled();
    outside.remove();
  });

  it('stops listening once disposed', () => {
    stop();
    select('npm run check');
    drag(message);
    expect(writeText).not.toHaveBeenCalled();
  });
});
