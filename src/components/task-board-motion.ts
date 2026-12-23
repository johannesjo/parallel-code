import { createComputed, createEffect, on } from 'solid-js';
import { EASE_OUT, prefersMotion } from '../lib/reducedMotion';

type Point = { left: number; top: number };

export interface CardMotionPlan {
  /** Cards that stayed, with how far each moved; only those that moved. */
  moved: { id: string; dx: number; dy: number }[];
  added: string[];
  removed: string[];
}

/** Compares two layouts of cards, keyed by card id. Sub-pixel shifts don't count as moves. */
export function planCardMotion(
  before: ReadonlyMap<string, Point>,
  after: ReadonlyMap<string, Point>,
): CardMotionPlan {
  const plan: CardMotionPlan = { moved: [], added: [], removed: [] };
  for (const [id, now] of after) {
    const was = before.get(id);
    if (!was) {
      plan.added.push(id);
      continue;
    }
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) plan.moved.push({ id, dx, dy });
  }
  for (const id of before.keys()) if (!after.has(id)) plan.removed.push(id);
  return plan;
}

const MOVE_MS = 220;
const FADE_MS = 160;

type Card = { el: HTMLElement; rect: DOMRect };

// Ideas animate like cards but keep their own marker: they aren't tasks to the keyboard.
const ANIMATED = '[data-board-card], [data-board-idea]';

function measureCards(container: HTMLElement): Map<string, Card> {
  const cards = new Map<string, Card>();
  for (const el of container.querySelectorAll<HTMLElement>(ANIMATED)) {
    const id = el.dataset.boardCard ?? el.dataset.boardIdea;
    if (id) cards.set(id, { el, rect: el.getBoundingClientRect() });
  }
  return cards;
}

const resized = (was: DOMRect, now: DOMRect): boolean =>
  Math.abs(was.width - now.width) >= 1 || Math.abs(was.height - now.height) >= 1;

const toPoints = (cards: Map<string, Card>): Map<string, Point> =>
  new Map([...cards].map(([id, { rect }]) => [id, { left: rect.left, top: rect.top }]));

/** Leaves a removed card where it stood, fading, above the cards that close the gap. */
function fadeOutGhost(container: HTMLElement, card: Card): void {
  const box = container.getBoundingClientRect();
  const ghost = card.el;
  // No longer a card: keyboard and card lookups must not find it.
  delete ghost.dataset.boardCard;
  delete ghost.dataset.boardTaskId;
  delete ghost.dataset.boardIdea;
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: 'absolute',
    left: `${card.rect.left - box.left + container.scrollLeft - container.clientLeft}px`,
    top: `${card.rect.top - box.top + container.scrollTop - container.clientTop}px`,
    width: `${card.rect.width}px`,
    height: `${card.rect.height}px`,
    margin: '0',
    pointerEvents: 'none',
    // Gliding cards sit at 1 while they pass others.
    zIndex: '2',
  });
  container.append(ghost);
  ghost
    .animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(0.97)' }], {
      duration: FADE_MS,
      easing: EASE_OUT,
      fill: 'forwards',
    })
    .finished.then(
      () => ghost.remove(),
      () => ghost.remove(),
    );
}

/** A glide: how far its card started from `to`, where the card ends up. */
type Glide = { dx: number; dy: number; to: Point };
/** A glide cut short by a board update, and where on the timeline it was. */
type Interrupted = { glide: Glide; startTime: number | null; at: number };

const sameSpot = (a: Point, b: Point): boolean =>
  Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1;

/**
 * Animates the board's cards between layouts (FLIP): a card that changes lane
 * or place glides from where it was, a new card fades in, and a removed one
 * fades out where it stood. `layout` is the data the cards render from; the
 * cards are measured before Solid applies a change to it and animated after.
 */
export function useCardMotion(container: () => HTMLElement | undefined, layout: () => unknown) {
  let before: { box: DOMRect; cards: Map<string, Card> } | undefined;
  const moving = new WeakMap<HTMLElement, Glide & { anim: Animation }>();

  function startGlide(el: HTMLElement, glide: Glide): Animation {
    const keyframes = [
      { transform: `translate(${glide.dx}px, ${glide.dy}px)` },
      { transform: 'none' },
    ];
    const anim = el.animate(keyframes, { duration: MOVE_MS, easing: EASE_OUT });
    moving.set(el, { ...glide, anim });
    // A card changing lane or moving up its lane now comes earlier in the page
    // than cards it passes, which would otherwise paint over it.
    if (Math.abs(glide.dx) >= 1 || glide.dy >= 1) el.style.zIndex = '1';
    const settle = () => {
      if (moving.get(el)?.anim === anim) el.style.zIndex = '';
    };
    anim.finished.then(settle, settle);
    return anim;
  }

  /**
   * Cancels every glide, so cards are measured where they will end, and
   * returns the ones that were under way by card id: Solid may re-create a
   * card's element when its lane re-renders.
   */
  function stopGlides(root: HTMLElement, was: Map<string, Card>) {
    const gliding = new Map<string, Interrupted>();
    for (const [id, { el }] of was) {
      const running = moving.get(el);
      const at = running?.anim.currentTime;
      if (running?.anim.playState === 'running' && typeof at === 'number') {
        const { dx, dy, to } = running;
        const start = running.anim.startTime;
        gliding.set(id, {
          glide: { dx, dy, to },
          startTime: typeof start === 'number' ? start : null,
          at,
        });
      }
      running?.anim.cancel();
    }
    for (const el of root.querySelectorAll<HTMLElement>(ANIMATED)) moving.get(el)?.anim.cancel();
    return gliding;
  }

  /**
   * Boards update in bursts, often several times within one glide. A card
   * still headed for the same place carries on, in the same frame, rather
   * than restarting its curve from where it is, which reads as a stutter.
   * Other cards that moved glide from where they were.
   */
  function glideMoved(
    moved: CardMotionPlan['moved'],
    after: Map<string, Card>,
    gliding: Map<string, Interrupted>,
  ): void {
    const resumed = new Set<string>();
    for (const [id, { el, rect }] of after) {
      const cut = gliding.get(id);
      if (!cut || !sameSpot(cut.glide.to, rect)) continue;
      const anim = startGlide(el, cut.glide);
      // The old start time keeps it on the timeline; a glide started this
      // frame has none yet, so it resumes from its elapsed time instead.
      if (cut.startTime === null) anim.currentTime = cut.at;
      else anim.startTime = cut.startTime;
      resumed.add(id);
    }
    for (const { id, dx, dy } of moved) {
      const card = after.get(id);
      if (card && !resumed.has(id)) startGlide(card.el, { dx, dy, to: card.rect });
    }
  }

  // Pure computations run before the render effects that update the DOM.
  createComputed(
    on(layout, () => {
      const root = container();
      before =
        root && prefersMotion()
          ? { box: root.getBoundingClientRect(), cards: measureCards(root) }
          : undefined;
    }),
  );

  createEffect(
    on(
      layout,
      () => {
        const root = container();
        const measured = before;
        before = undefined;
        if (!root || !measured || typeof root.animate !== 'function') return;
        const gliding = stopGlides(root, measured.cards);
        // The board resized in the same change, e.g. its side panel closed as a
        // task left: every card moved with it, and lanes may have unstacked, so
        // gliding them all would only throw the whole board around.
        if (resized(measured.box, root.getBoundingClientRect())) return;
        const was = measured.cards;
        const after = measureCards(root);
        const plan = planCardMotion(toPoints(was), toPoints(after));
        glideMoved(plan.moved, after, gliding);
        for (const id of plan.added) {
          after.get(id)?.el.animate([{ opacity: 0, transform: 'scale(0.97)' }, {}], {
            duration: FADE_MS,
            easing: EASE_OUT,
          });
        }
        for (const id of plan.removed) {
          const card = was.get(id);
          if (card && !card.el.isConnected) fadeOutGhost(root, card);
        }
      },
      { defer: true },
    ),
  );
}
