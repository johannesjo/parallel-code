import type { JSX } from 'solid-js';
import { Portal } from 'solid-js/web';

/**
 * Cards for the user, kept above the prompt box so that one that comes or goes never
 * moves it. A chat brings its own prompt box: while one is on show, the cards go into the
 * place it offers above that box; otherwise they stay where this is written. A portal,
 * because it creates them once, so they keep their state wherever they go, and hands
 * their events on from here, so a click in a card is no click in the chat.
 */
export function CardsAbovePrompt(props: {
  chatPlace: HTMLElement | undefined;
  children: JSX.Element;
}) {
  let home: HTMLDivElement | undefined;
  return (
    // Without boxes of their own, both wrappers leave the layout to whoever holds the cards.
    <div ref={home} style={{ display: 'contents' }}>
      <Portal mount={props.chatPlace ?? home} ref={(cards) => (cards.style.display = 'contents')}>
        {props.children}
      </Portal>
    </div>
  );
}
