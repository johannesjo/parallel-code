import { For, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCardMotion } from './task-board-motion';

vi.mock('../lib/reducedMotion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/reducedMotion')>()),
  prefersMotion: () => true,
}));

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('useCardMotion', () => {
  it('fades ideas in when added and leaves a fading ghost when removed', () => {
    const animate = vi.fn(() => ({ cancel() {}, finished: new Promise<void>(() => {}) }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
    const [ideas, setIdeas] = createSignal(['a']);
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(() => {
      let root: HTMLDivElement | undefined;
      useCardMotion(() => root, ideas);
      return (
        <div ref={root}>
          <For each={ideas()}>{(id) => <li data-board-idea={id}>{id}</li>}</For>
        </div>
      );
    }, host);

    setIdeas(['b', 'a']);
    const added = host.querySelector('[data-board-idea="b"]');
    expect(animate.mock.contexts).toContain(added);

    setIdeas(['a']);
    const ghost = [...host.querySelectorAll('li')].find((li) => li.textContent === 'b');
    expect(ghost?.getAttribute('aria-hidden')).toBe('true');
    expect(ghost?.hasAttribute('data-board-idea')).toBe(false);
    // Above the cards that glide up to close its gap.
    expect(ghost?.style.zIndex).toBe('2');
    expect(animate.mock.contexts).toContain(ghost);
  });

  it('glides cards that moved, but not when the board resized in the same change', () => {
    const animate = vi.fn(() => ({ cancel() {}, finished: new Promise<void>(() => {}) }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
    // Cards stack 50px apart; the board is as wide as it has cards, like lanes unstacking.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.boardCard) {
        const row = [...(this.parentElement?.children ?? [])].indexOf(this);
        return new DOMRect(0, row * 50, 200, 40);
      }
      return new DOMRect(0, 0, this.childElementCount * 100, 600);
    });
    const [cards, setCards] = createSignal(['a', 'b']);
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(() => {
      let root: HTMLDivElement | undefined;
      useCardMotion(() => root, cards);
      return (
        <div ref={root}>
          <For each={cards()}>{(id) => <li data-board-card={id}>{id}</li>}</For>
        </div>
      );
    }, host);

    setCards(['b', 'a']);
    expect(animate).toHaveBeenCalledTimes(2);

    animate.mockClear();
    setCards(['c', 'a', 'b']);
    expect(animate).not.toHaveBeenCalled();
  });

  it('keeps a glide going when the board updates without moving its card again', async () => {
    type Fake = {
      playState: string;
      currentTime: number | null;
      startTime: number | null;
      finish: () => void;
    };
    const made: Fake[] = [];
    const animate = vi.fn((_keyframes: Keyframe[], _options?: KeyframeAnimationOptions) => {
      let finish = () => {};
      let fail = (_reason: unknown) => {};
      const finished = new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      const anim = {
        playState: 'running',
        currentTime: 0 as number | null,
        startTime: null as number | null,
        finished,
        finish,
        cancel() {
          anim.playState = 'idle';
          fail(new DOMException('cancelled', 'AbortError'));
        },
      };
      made.push(anim);
      return anim;
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
    // Two lanes side by side: a card's lane is its list, its row its place in it.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.boardCard) {
        const lane = [...(this.parentElement?.parentElement?.children ?? [])].indexOf(
          this.parentElement as Element,
        );
        const row = [...(this.parentElement?.children ?? [])].indexOf(this);
        return new DOMRect(lane * 250, row * 50, 200, 40);
      }
      return new DOMRect(0, 0, 500, 600);
    });
    const [lanes, setLanes] = createSignal([['a', 'b'], []] as string[][]);
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(() => {
      let root: HTMLDivElement | undefined;
      useCardMotion(() => root, lanes);
      return (
        <div ref={root}>
          <For each={lanes()}>
            {(cards) => (
              <ul>
                <For each={cards}>{(id) => <li data-board-card={id}>{id}</li>}</For>
              </ul>
            )}
          </For>
        </div>
      );
    }, host);
    const card = (id: string) => host.querySelector<HTMLElement>(`[data-board-card="${id}"]`);

    // b changes lane: it glides from the left lane and passes over other cards.
    const moved = [['a'], ['b']];
    setLanes(moved);
    const glide = made.at(-1);
    expect(animate.mock.calls.at(-1)?.[0]).toEqual([
      { transform: 'translate(-250px, 50px)' },
      { transform: 'none' },
    ]);
    expect(card('b')?.style.zIndex).toBe('1');

    // The board updates mid-glide without moving b: the glide carries on, on
    // its own clock, rather than restarting or holding for a frame.
    if (glide) Object.assign(glide, { currentTime: 90, startTime: 1000 });
    animate.mockClear();
    // Same lane lists, so b keeps its element.
    setLanes([...moved]);
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]?.[0]).toEqual([
      { transform: 'translate(-250px, 50px)' },
      { transform: 'none' },
    ]);
    expect(made.at(-1)?.startTime).toBe(1000);
    // The cancelled glide's cleanup runs later and must not lower the resumed one.
    await Promise.resolve();
    expect(card('b')?.style.zIndex).toBe('1');

    // Updated again before that glide got its start time (the same frame): it
    // resumes from how far it had run.
    const pending = made.at(-1);
    if (pending) Object.assign(pending, { currentTime: 30, startTime: null });
    // New lane lists: Solid re-creates b's element, and the glide follows b.
    setLanes([['a'], ['b']]);
    expect(made.at(-1)?.currentTime).toBe(30);

    // Moved again mid-glide: a fresh glide starts toward the new place.
    animate.mockClear();
    setLanes([['a', 'b'], []]);
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]?.[0]).toEqual([
      { transform: 'translate(250px, -50px)' },
      { transform: 'none' },
    ]);
    expect(made.at(-1)?.startTime).toBe(null);

    // Landed: b no longer needs to sit above other cards.
    made.at(-1)?.finish();
    await Promise.resolve();
    expect(card('b')?.style.zIndex).toBe('');

    // Within a lane, as in stacked lanes: b moving up passes a moving down.
    setLanes([['b', 'a'], []]);
    expect(card('b')?.style.zIndex).toBe('1');
    expect(card('a')?.style.zIndex).toBe('');
  });
});
