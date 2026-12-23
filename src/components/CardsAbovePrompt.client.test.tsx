import { render } from 'solid-js/web';
import { Show, createSignal } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CardsAbovePrompt } from './CardsAbovePrompt';

let host: HTMLDivElement;
let dispose: () => void;
let setChatPlace: (place: HTMLElement | undefined) => void;
let setOffered: (offered: boolean) => void;
const mounts = vi.fn();
const onChatClick = vi.fn();
const onHomeClick = vi.fn();

function Card() {
  mounts();
  return (
    <section class="card">
      <input />
    </section>
  );
}

const find = <T extends HTMLElement>(selector: string) => {
  const element = host.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};
/** Where the card is: in the chat, or where the host wrote it. */
const cardIsIn = () => find('.card').closest('.chat-place, .home')?.className;

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  const [chatPlace, setPlace] = createSignal<HTMLElement>();
  const [offered, setOffer] = createSignal(true);
  setChatPlace = setPlace;
  setOffered = setOffer;
  dispose = render(
    () => (
      <>
        <div class="chat" onClick={onChatClick}>
          <div class="chat-place" />
          <textarea />
        </div>
        <div class="home" onClick={onHomeClick}>
          <CardsAbovePrompt chatPlace={chatPlace()}>
            <Show when={offered()}>
              <Card />
            </Show>
          </CardsAbovePrompt>
        </div>
      </>
    ),
    host,
  );
});
afterEach(() => {
  dispose();
  host.remove();
});

it('moves the card into the chat and back as the same card, with what the user did in it', () => {
  expect(cardIsIn()).toBe('home');
  const card = find('.card');
  find<HTMLInputElement>('.card input').value = 'Half filled in';

  setChatPlace(find('.chat-place'));
  expect(cardIsIn()).toBe('chat-place');
  setChatPlace(undefined);
  expect(cardIsIn()).toBe('home');

  expect(find('.card')).toBe(card);
  expect(find<HTMLInputElement>('.card input').value).toBe('Half filled in');
  expect(mounts).toHaveBeenCalledTimes(1);
});

it('leaves the caret in the message box while a card comes and goes', () => {
  setOffered(false);
  setChatPlace(find('.chat-place'));
  const box = find<HTMLTextAreaElement>('textarea');
  box.value = 'Half a message';
  box.focus();
  box.setSelectionRange(4, 4);

  setOffered(true);
  expect(cardIsIn()).toBe('chat-place');
  setOffered(false);

  expect(document.activeElement).toBe(box);
  expect(box.selectionStart).toBe(4);
});

// The chat's own handlers select its pane, open its links and show its right-click menu.
it('sends a click in the card to the handlers around its own place, not the chat’s', () => {
  setChatPlace(find('.chat-place'));
  find('.card input').click();
  expect(onHomeClick).toHaveBeenCalledTimes(1);
  expect(onChatClick).not.toHaveBeenCalled();
});
