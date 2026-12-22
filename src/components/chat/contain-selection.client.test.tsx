import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { containSelection } from './contain-selection';

// happy-dom has no layout or selection by mouse, so the scroller's box, the caret lookup
// and the browser's own selection are faked: a 100x100 box at (200, 100).
let chat: HTMLDivElement;
let scroller: HTMLDivElement;
let answer: Text;
let sidebar: HTMLElement;
let stop: () => void;
let frames: FrameRequestCallback[];
let caret: { offsetNode: Node; offset: number } | null;
const caretAt = vi.fn((_x: number, _y: number) => caret);
const selection = {
  anchorNode: null as Node | null,
  focusNode: null as Node | null,
  focusOffset: 0,
  extend: vi.fn((node: Node, offset: number) => {
    selection.focusNode = node;
    selection.focusOffset = offset;
  }),
};

function nativeSelect(focus: Node, offset: number) {
  selection.focusNode = focus;
  selection.focusOffset = offset;
}
function mouse(type: string, target: EventTarget, x: number, y: number, init = { buttons: 1 }) {
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, ...init }),
  );
}
function frame() {
  const due = frames;
  frames = [];
  due.forEach((callback) => callback(0));
}

beforeEach(() => {
  frames = [];
  caret = null;
  caretAt.mockClear();
  selection.extend.mockClear();
  chat = document.createElement('div');
  scroller = document.createElement('div');
  scroller.className = 'chat-scroll';
  chat.append(scroller);
  answer = document.createTextNode('An answer with words');
  scroller.append(answer);
  sidebar = document.createElement('aside');
  document.body.append(sidebar, chat);
  scroller.getBoundingClientRect = () => new DOMRect(200, 100, 100, 100);
  Object.defineProperty(scroller, 'clientWidth', { value: 100 });
  Object.defineProperty(scroller, 'clientHeight', { value: 100 });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.spyOn(document, 'getSelection').mockReturnValue(selection as unknown as Selection);
  Object.defineProperty(document, 'caretPositionFromPoint', { value: caretAt, configurable: true });
  selection.anchorNode = answer;
  nativeSelect(answer, 10);
  stop = containSelection(chat);
  mouse('mousedown', scroller, 250, 150);
  scroller.dispatchEvent(new Event('selectstart', { bubbles: true }));
});
afterEach(() => {
  stop();
  chat.remove();
  sidebar.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'caretPositionFromPoint');
});

it('ends the selection at the edge nearest to a pointer over the sidebar', () => {
  caret = { offsetNode: answer, offset: 3 };
  mouse('mousemove', sidebar, 20, 150);
  nativeSelect(sidebar, 0);
  frame();
  expect(caretAt).toHaveBeenCalledWith(201, 150);
  expect(selection.focusNode).toBe(answer);
  expect(selection.focusOffset).toBe(3);
});

it('leaves a selection inside the chat to the browser', () => {
  mouse('mousemove', scroller, 260, 150);
  nativeSelect(answer, 12);
  frame();
  expect(selection.extend).not.toHaveBeenCalled();
});

it('leaves an existing selection alone when the press starts none, as on the scrollbar', () => {
  mouse('mouseup', scroller, 250, 150, { buttons: 0 });
  mouse('mousedown', scroller, 299, 150);
  caret = { offsetNode: answer, offset: 3 };
  mouse('mousemove', sidebar, 320, 180);
  frame();
  expect(selection.extend).not.toHaveBeenCalled();
});

it('keeps up with auto-scroll while the pointer rests outside', () => {
  caret = { offsetNode: answer, offset: 12 };
  mouse('mousemove', document.body, 250, 500);
  frame();
  caret = { offsetNode: answer, offset: 18 };
  frame();
  expect(caretAt).toHaveBeenLastCalledWith(250, 199);
  expect(selection.focusOffset).toBe(18);
});

it('keeps the last good end where something covers the edge', () => {
  frame();
  caret = { offsetNode: sidebar, offset: 0 };
  mouse('mousemove', sidebar, 20, 150);
  nativeSelect(sidebar, 0);
  frame();
  expect(selection.focusNode).toBe(answer);
  expect(selection.focusOffset).toBe(10);
});

it('corrects the selection before other mouseup listeners read it, then lets go', () => {
  caret = { offsetNode: answer, offset: 3 };
  nativeSelect(sidebar, 0);
  let seen: Node | null = null;
  const read = () => (seen = selection.focusNode);
  window.addEventListener('mouseup', read, { once: true });
  mouse('mouseup', sidebar, 20, 150, { buttons: 0 });
  expect(seen).toBe(answer);
  nativeSelect(sidebar, 0);
  frame();
  expect(selection.focusNode).toBe(sidebar);
  expect(frames).toHaveLength(0);
});

it('keeps a selection started in an approval card out of the transcript', () => {
  mouse('mouseup', scroller, 250, 150, { buttons: 0 });
  const dock = document.createElement('div');
  dock.className = 'chat-composer-dock';
  const card = document.createTextNode('Run npm test?');
  const field = document.createElement('textarea');
  dock.append(card, field);
  chat.append(dock);
  dock.getBoundingClientRect = () => new DOMRect(200, 200, 100, 50);
  Object.defineProperty(dock, 'clientWidth', { value: 100 });
  Object.defineProperty(dock, 'clientHeight', { value: 50 });
  selection.anchorNode = card;
  mouse('mousedown', dock, 250, 220);
  dock.dispatchEvent(new Event('selectstart', { bubbles: true }));
  caret = { offsetNode: card, offset: 4 };
  mouse('mousemove', document.body, 250, 20);
  nativeSelect(answer, 0);
  frame();
  expect(caretAt).toHaveBeenLastCalledWith(250, 201);
  expect(selection.focusNode).toBe(card);

  // The message box is no place for the end: its offsets are not the document's.
  caret = { offsetNode: field, offset: 9 };
  nativeSelect(answer, 0);
  frame();
  expect(selection.focusNode).toBe(card);
  expect(selection.focusOffset).toBe(4);
});

it('keeps a selection started in the status row out of the transcript', () => {
  mouse('mouseup', scroller, 250, 150, { buttons: 0 });
  const row = document.createElement('div');
  row.className = 'chat-status';
  const text = document.createTextNode('Working… · npm test');
  row.append(text);
  chat.append(row);
  row.getBoundingClientRect = () => new DOMRect(200, 200, 100, 36);
  Object.defineProperty(row, 'clientWidth', { value: 100 });
  Object.defineProperty(row, 'clientHeight', { value: 36 });
  selection.anchorNode = text;
  mouse('mousedown', row, 250, 210);
  row.dispatchEvent(new Event('selectstart', { bubbles: true }));
  caret = { offsetNode: text, offset: 4 };
  mouse('mousemove', document.body, 250, 20);
  nativeSelect(answer, 0);
  frame();
  // Looked up at the row's own edge, not at the pointer over the transcript.
  expect(caretAt).toHaveBeenLastCalledWith(250, 201);
  expect(selection.focusNode).toBe(text);
});

it('leaves a drag from the message box to the browser', () => {
  mouse('mouseup', scroller, 250, 150, { buttons: 0 });
  const field = document.createElement('textarea');
  chat.append(field);
  mouse('mousedown', field, 250, 220);
  frame();
  expect(frames).toHaveLength(0);
});

it.each([
  ['a lost release', () => mouse('mousemove', sidebar, 20, 150, { buttons: 0 })],
  [
    'dragging the selected text',
    () => scroller.dispatchEvent(new Event('dragstart', { bubbles: true })),
  ],
  ['disposal', () => stop()],
])('lets go after %s', (_name, end) => {
  end();
  frame();
  expect(frames).toHaveLength(0);
});
