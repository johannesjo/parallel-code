import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnnotationMarker } from './AnnotationMarker';
import type { DocumentAnnotation, DocumentAnnotationKind } from './types';
import { dismissPinnedBubbles, focusAnnotation, resetWorkspaceUi } from './workspace-ui';

// The numbers come from the panel's list; this file fixes them to test the mark itself.
const { numbers } = vi.hoisted(() => ({ numbers: new Map<string, number>() }));
vi.mock('./comment-list', () => ({ commentNumber: (id: string) => numbers.get(id) }));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  resetWorkspaceUi();
  numbers.clear();
  vi.restoreAllMocks();
});

function annotation(id: string, text: string, kind: DocumentAnnotationKind): DocumentAnnotation {
  return {
    id,
    kind,
    text,
    anchor: {
      path: 'notes.md',
      baseSha: null,
      startLine: 1,
      endLine: 2,
      quote: 'The passage',
      prefix: '',
      suffix: '',
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    resolved: false,
  };
}

function mount(annotations: DocumentAnnotation[]): HTMLDivElement {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <AnnotationMarker annotations={annotations} />, host));
  return host;
}

describe('AnnotationMarker', () => {
  it('hides a pinned portal with its panel and restores it without losing its state', () => {
    const [visible, setVisible] = createSignal(true);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <AnnotationMarker
            annotations={[annotation('a', 'Keep this note', 'note')]}
            floatingUiVisible={visible()}
          />
        ),
        host,
      ),
    );
    host.querySelector<HTMLButtonElement>('.docws-marker-btn')?.click();
    const pop = document.querySelector<HTMLElement>('.docws-marker-pop');
    expect(pop?.classList.contains('is-open')).toBe(true);
    setVisible(false);
    expect(pop?.classList.contains('is-open')).toBe(false);
    expect(pop?.inert).toBe(true);
    setVisible(true);
    expect(pop?.classList.contains('is-open')).toBe(true);
    expect(pop?.textContent).toContain('Keep this note');
  });

  it('shows the number of its comment, and names it for a screen reader', () => {
    numbers.set('a', 3);
    const host = mount([annotation('a', 'A thought', 'note')]);

    const button = host.querySelector<HTMLButtonElement>('.docws-marker-btn');

    expect(button?.getAttribute('aria-label')).toBe('Comment 3 on this passage');
    expect(button?.textContent).toBe('3');
    expect(button?.querySelector('svg')).toBeNull();
  });

  it('lists every number of a block that holds several comments', () => {
    numbers.set('a', 2);
    numbers.set('b', 3);
    numbers.set('c', 4);
    numbers.set('d', 5);
    const host = mount(['a', 'b', 'c', 'd'].map((id) => annotation(id, `Thought ${id}`, 'note')));

    const button = host.querySelector<HTMLButtonElement>('.docws-marker-btn');

    expect(button?.textContent).toBe('2 3 4 +1');
    expect(button?.getAttribute('aria-label')).toBe('Comments 2, 3, 4 and 5 on this passage');
  });

  it('spins while a legacy question waits on its agent', () => {
    const host = mount([
      { ...annotation('b', 'A doubt', 'question'), answerStatus: 'pending' as const },
    ]);

    expect(host.querySelector('.docws-marker-btn .inline-spinner')).not.toBeNull();
    expect(host.querySelector('.docws-marker-btn')?.getAttribute('aria-label')).toBe(
      'Comment on this passage, waiting for an answer',
    );
  });

  it('never spins for a comment or an answered question', () => {
    numbers.set('a', 1);
    numbers.set('b', 2);
    const answered = mount([
      { ...annotation('b', 'A doubt', 'question'), answerStatus: 'answered' as const },
    ]);
    const note = mount([annotation('a', 'A thought', 'note')]);

    for (const host of [answered, note]) expect(host.querySelector('.inline-spinner')).toBeNull();
  });

  it('keeps the notes out of the prose, floating over the window', () => {
    const host = mount([annotation('a', 'A thought', 'note')]);

    const pop = document.querySelector<HTMLElement>('.docws-marker-pop');
    expect(pop?.textContent).toContain('A thought');
    // Nothing but the symbol in the block: the popover cannot be clipped by a
    // page element or covered by the composer, so it is not inside either.
    expect(host.firstElementChild?.className).toContain('docws-marker');
    expect(host.contains(pop)).toBe(false);
    expect(document.body.contains(pop)).toBe(true);
  });

  it('opens on hover and holds while the pointer crosses onto the popover', async () => {
    const host = mount([annotation('a', 'A thought', 'note')]);
    const marker = host.querySelector<HTMLElement>('.docws-marker');
    const pop = document.querySelector<HTMLElement>('.docws-marker-pop');
    expect(pop?.classList.contains('is-open')).toBe(false);

    marker?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(pop?.classList.contains('is-open')).toBe(true);
    expect(pop?.style.top).toMatch(/px$/);

    marker?.dispatchEvent(new MouseEvent('mouseleave'));
    pop?.dispatchEvent(new MouseEvent('mouseenter'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(pop?.classList.contains('is-open')).toBe(true);

    pop?.dispatchEvent(new MouseEvent('mouseleave'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(pop?.classList.contains('is-open')).toBe(false);
  });

  it('shuts the note it came from at once, with no fade, when the pointer enters another', () => {
    const first = mount([annotation('a', 'A thought', 'note')]);
    const second = mount([annotation('b', 'Another', 'note')]);
    const [firstPop, secondPop] = document.querySelectorAll<HTMLElement>('.docws-marker-pop');

    first.querySelector('.docws-marker')?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(firstPop?.classList.contains('is-open')).toBe(true);

    first.querySelector('.docws-marker')?.dispatchEvent(new MouseEvent('mouseleave'));
    second.querySelector('.docws-marker')?.dispatchEvent(new MouseEvent('mouseenter'));

    expect(firstPop?.classList.contains('is-open')).toBe(false);
    expect(firstPop?.classList.contains('is-replaced')).toBe(true);
    expect(secondPop?.classList.contains('is-open')).toBe(true);
    expect(secondPop?.classList.contains('is-replaced')).toBe(false);
  });

  it('fades as usual once the pointer has left the other symbol, or it is gone', () => {
    const first = mount([annotation('a', 'A thought', 'note')]);
    const second = mount([annotation('b', 'Another', 'note')]);
    const [firstPop] = document.querySelectorAll<HTMLElement>('.docws-marker-pop');
    const secondMarker = second.querySelector('.docws-marker');

    secondMarker?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(firstPop?.classList.contains('is-replaced')).toBe(true);
    secondMarker?.dispatchEvent(new MouseEvent('mouseleave'));
    expect(firstPop?.classList.contains('is-replaced')).toBe(false);

    // Its last note deleted under the pointer: no mouseleave comes.
    secondMarker?.dispatchEvent(new MouseEvent('mouseenter'));
    disposers.pop()?.();
    expect(firstPop?.classList.contains('is-replaced')).toBe(false);
    expect(first.querySelector('.docws-marker')).not.toBeNull();
  });

  it('keeps the note it came from shut when the pointer leaves the other symbol within the hold', () => {
    const first = mount([annotation('a', 'A thought', 'note')]);
    const second = mount([annotation('b', 'Another', 'note')]);
    const [firstPop] = document.querySelectorAll<HTMLElement>('.docws-marker-pop');
    const firstMarker = first.querySelector('.docws-marker');
    const secondMarker = second.querySelector('.docws-marker');
    // Quicker than the hover hold: the first symbol's timer is still running.
    const passOverSecond = () => {
      firstMarker?.dispatchEvent(new MouseEvent('mouseleave'));
      secondMarker?.dispatchEvent(new MouseEvent('mouseenter'));
      secondMarker?.dispatchEvent(new MouseEvent('mouseleave'));
    };

    firstMarker?.dispatchEvent(new MouseEvent('mouseenter'));
    passOverSecond();
    expect(firstPop?.classList.contains('is-open')).toBe(false);

    firstMarker?.dispatchEvent(new MouseEvent('mouseenter'));
    first.querySelector<HTMLButtonElement>('.docws-marker-btn')?.click();
    passOverSecond();
    expect(firstPop?.classList.contains('is-open')).toBe(false);
  });

  it('lets a pinned note give way to the one the pointer enters, unless typing in it', () => {
    const first = mount([annotation('a', 'A thought', 'note')]);
    const second = mount([annotation('b', 'Another', 'note')]);
    const [firstPop] = document.querySelectorAll<HTMLElement>('.docws-marker-pop');
    const pin = first.querySelector<HTMLButtonElement>('.docws-marker-btn');
    const enterSecond = () => {
      second.querySelector('.docws-marker')?.dispatchEvent(new MouseEvent('mouseleave'));
      second.querySelector('.docws-marker')?.dispatchEvent(new MouseEvent('mouseenter'));
    };

    pin?.click();
    enterSecond();
    expect(firstPop?.classList.contains('is-open')).toBe(false);
    expect(pin?.getAttribute('aria-expanded')).toBe('false');

    // Focus on one of its buttons is no reason to keep two notes up.
    first.querySelector('.docws-marker')?.dispatchEvent(new MouseEvent('mouseenter'));
    pin?.click();
    firstPop?.querySelector<HTMLButtonElement>('[aria-label="Edit comment"]')?.focus();
    enterSecond();
    expect(firstPop?.classList.contains('is-open')).toBe(false);

    // Editing a comment in it must not be cut off by the pointer passing over a symbol.
    first.querySelector('.docws-marker')?.dispatchEvent(new MouseEvent('mouseenter'));
    pin?.click();
    firstPop?.querySelector<HTMLButtonElement>('[aria-label="Edit comment"]')?.click();
    firstPop?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    enterSecond();
    expect(firstPop?.classList.contains('is-open')).toBe(true);

    // The edit lives in the document store, past this test's markers.
    [...(firstPop?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      .find((b) => b.textContent === 'Cancel')
      ?.click();
  });

  it('shortens the time in the popover but keeps the exact stamp reachable', () => {
    mount([annotation('a', 'A thought', 'note')]);
    const time = document.querySelector<HTMLElement>('.docws-marker-pop .docws-bubble-time');
    const exact = new Date('2026-01-01T00:00:00.000Z').toLocaleString();

    // The meta line is cramped, so the stamp travels in the
    // title and the machine-readable value in the attribute, leaving only the
    // short form to take space.
    expect(time?.tagName).toBe('TIME');
    expect(time?.getAttribute('datetime')).toBe('2026-01-01T00:00:00.000Z');
    expect(time?.title).toBe(exact);
    expect(time?.textContent).toMatch(/\d/);
    expect(time?.textContent?.length ?? 0).toBeLessThan(exact.length);
  });

  it('lets go of its click-outside listener when unpinned and when unmounted', () => {
    const added = vi.spyOn(document, 'addEventListener');
    const removed = vi.spyOn(document, 'removeEventListener');
    const host = mount([annotation('a', 'A thought', 'note')]);
    const button = host.querySelector<HTMLButtonElement>('.docws-marker-btn');
    const mousedowns = (spy: typeof added) =>
      spy.mock.calls.filter(([type]) => type === 'mousedown').length;

    button?.click();
    button?.click();
    button?.click();
    expect(mousedowns(added)).toBe(2);
    expect(mousedowns(removed)).toBe(1);

    disposers.pop()?.();

    expect(mousedowns(removed)).toBe(2);
    added.mockRestore();
    removed.mockRestore();
  });

  it('pins the notes open on a click and lets Escape close them again', () => {
    const host = mount([annotation('a', 'A thought', 'note')]);
    const marker = host.querySelector<HTMLElement>('.docws-marker');
    const button = host.querySelector<HTMLButtonElement>('.docws-marker-btn');

    button?.click();
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(marker?.className).toContain('is-pinned');
    expect(document.querySelector('.docws-marker-pop')?.classList.contains('is-open')).toBe(true);

    marker?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(marker?.className).not.toContain('is-pinned');
    expect(document.querySelector('.docws-marker-pop')?.classList.contains('is-open')).toBe(false);
  });

  it('takes Escape from inside the popover for itself and hands the focus back', () => {
    const host = mount([annotation('a', 'A thought', 'note')]);
    const button = host.querySelector<HTMLButtonElement>('.docws-marker-btn');
    const pop = document.querySelector<HTMLElement>('.docws-marker-pop');
    const resolve = pop?.querySelector<HTMLButtonElement>('button');
    const escaped = vi.fn();
    window.addEventListener('keydown', escaped);

    button?.click();
    resolve?.focus();
    resolve?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // The window's shortcuts would read the same key as "close the workspace".
    expect(escaped).not.toHaveBeenCalled();
    expect(pop?.classList.contains('is-open')).toBe(false);
    expect(document.activeElement).toBe(button);
    window.removeEventListener('keydown', escaped);
  });

  it('closes a bubble that focus alone holds open, and stays closed on the symbol', () => {
    const host = mount([annotation('a', 'A thought', 'note')]);
    const marker = host.querySelector<HTMLElement>('.docws-marker');
    const button = host.querySelector<HTMLButtonElement>('.docws-marker-btn');
    const pop = document.querySelector<HTMLElement>('.docws-marker-pop');

    button?.focus();
    expect(pop?.classList.contains('is-open')).toBe(true);

    marker?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(pop?.classList.contains('is-open')).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it('lets the workspace dismiss a pinned bubble from wherever the focus is', () => {
    const host = mount([annotation('a', 'A thought', 'note')]);
    const button = host.querySelector<HTMLButtonElement>('.docws-marker-btn');
    const pop = document.querySelector<HTMLElement>('.docws-marker-pop');

    expect(dismissPinnedBubbles()).toBe(false);
    button?.click();
    expect(pop?.classList.contains('is-open')).toBe(true);

    expect(dismissPinnedBubbles()).toBe(true);
    expect(pop?.classList.contains('is-open')).toBe(false);
    expect(dismissPinnedBubbles()).toBe(false);
  });
});

it('reveals and focuses the requested note within a multi-note popup', async () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  mount([annotation('first', 'First note', 'note'), annotation('last', 'Later note', 'note')]);
  const later = document.querySelector<HTMLElement>('[data-annotation-id="last"]');
  focusAnnotation('last');
  await vi.waitFor(() => expect(document.activeElement).toBe(later));
  expect(document.querySelector('.docws-marker-pop')?.classList.contains('is-open')).toBe(true);
  expect(scroll.mock.instances).toContain(later);
});
