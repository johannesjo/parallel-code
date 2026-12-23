import { For, createSignal, type Component } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ReviewCommentCard } from './ReviewCommentCard';
import { ReviewSidebar } from './ReviewSidebar';
import type { ReviewAnnotation } from './review-types';

const annotation: ReviewAnnotation = {
  id: 'human-1',
  filePath: 'src/app.ts',
  startLine: 12,
  endLine: 12,
  selectedText: 'return value;',
  comment: 'Please clarify this return value.',
};

let dispose: (() => void) | undefined;
const onUpdate = vi.fn();
const onScrollTo = vi.fn();
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

interface Comments {
  list: ReviewAnnotation[];
  update: (id: string, comment: string) => void;
}

const InDiff = (props: Comments) => (
  <For each={props.list}>
    {(one) => (
      <ReviewCommentCard
        annotation={one}
        onDismiss={vi.fn()}
        onUpdate={(comment) => props.update(one.id, comment)}
      />
    )}
  </For>
);

const InSidebar = (props: Comments) => (
  <ReviewSidebar
    annotations={props.list}
    findings={[]}
    selectedFindingIds={new Set()}
    canSubmit
    submitting={false}
    onDismiss={vi.fn()}
    onUpdate={props.update}
    onScrollTo={onScrollTo}
    onSubmit={vi.fn()}
    onFindingSelected={vi.fn()}
    onFindingDismiss={vi.fn()}
    onFindingScrollTo={vi.fn()}
  />
);

/** Shows two comments, updated as the provider does: a saved one is a new object, so its row is new. */
function show(...places: Component<Comments>[]) {
  const [list, setList] = createSignal<ReviewAnnotation[]>([
    annotation,
    { ...annotation, id: 'human-2', comment: 'Rename this.' },
  ]);
  const update = (id: string, comment: string) => {
    onUpdate(id, comment);
    setList((all) => all.map((one) => (one.id === id ? { ...one, comment } : one)));
  };
  dispose = render(
    () => (
      <For each={places}>
        {(Place) => (
          <section>
            <Place list={list()} update={update} />
          </section>
        )}
      </For>
    ),
    document.body,
  );
}

function editButton(comment = annotation.comment): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `button[aria-label="Edit comment: ${comment}"]`,
  );
  if (!button) throw new Error(`No button to edit "${comment}"`);
  return button;
}

/** Starts editing the first comment and types into its field. */
function edit(text: string): HTMLInputElement {
  editButton().click();
  const field = document.querySelector('input');
  if (!field) throw new Error('No field to edit the comment in');
  field.focus();
  field.value = text;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return field;
}

/**
 * Presses a key in the field. Returns whether it reached the document
 * unhandled: the viewer's dialog listens there, and closes on an Escape.
 */
function press(field: HTMLInputElement, key: string): boolean {
  let unhandled = false;
  const dialog = (e: KeyboardEvent) => (unhandled = !e.defaultPrevented);
  document.addEventListener('keydown', dialog);
  field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  document.removeEventListener('keydown', dialog);
  return unhandled;
}

describe.each([
  ['in the diff', InDiff],
  ['in the sidebar', InSidebar],
])('editing a review comment %s', (_, Place) => {
  it('cancels on Escape without closing the viewer or saving', async () => {
    show(Place);
    expect(press(edit('A changed comment'), 'Escape')).toBe(false);
    expect(document.querySelector('input')).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(document.activeElement).toBe(editButton());
  });

  it('goes on from the saved comment after Enter', async () => {
    show(Place);
    press(edit('A changed comment'), 'Enter');
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(annotation.id, 'A changed comment');
    await Promise.resolve();
    expect(document.activeElement).toBe(editButton('A changed comment'));
  });

  it('saves when the focus moves on, and leaves it where it went', async () => {
    show(Place);
    const field = edit('A changed comment');
    editButton('Rename this.').focus();
    expect(field.isConnected).toBe(false);
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(annotation.id, 'A changed comment');
    await Promise.resolve();
    expect(document.activeElement).toBe(editButton('Rename this.'));
  });

  it('selects text by dragging over it instead of editing', () => {
    show(Place);
    const mouse = (type: string, clientX: number) =>
      editButton().dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1, clientX }));
    mouse('mousedown', 100);
    mouse('click', 160);
    expect(document.querySelector('input')).toBeNull();
    expect(onScrollTo).not.toHaveBeenCalled();

    mouse('mousedown', 160);
    mouse('click', 161);
    expect(document.querySelector('input')).not.toBeNull();
  });
});

it('goes back to the comment in the list it was edited in', async () => {
  show(InDiff, InSidebar);
  const [diff, sidebar] = document.querySelectorAll('section');
  for (const place of [sidebar, diff]) {
    place?.querySelector<HTMLElement>('[aria-label^="Edit comment"]')?.click();
    const field = document.querySelector('input');
    if (!field) throw new Error('No field to edit the comment in');
    field.value += ' Thanks.';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    press(field, 'Enter');
    await Promise.resolve();
    expect(place?.contains(document.activeElement)).toBe(true);
  }
  expect(document.activeElement).toBe(editButton(`${annotation.comment} Thanks. Thanks.`));
});

it('goes to the code of a comment in the sidebar with the keyboard too', () => {
  show(InSidebar);
  document.querySelector<HTMLElement>('button[aria-label="Go to src/app.ts:12-12"]')?.click();
  expect(onScrollTo).toHaveBeenCalledExactlyOnceWith(annotation);
});

it('shows a comment that cannot be edited as plain text', () => {
  dispose = render(
    () => <ReviewCommentCard annotation={annotation} onDismiss={vi.fn()} />,
    document.body,
  );
  expect(document.body.textContent).toContain(annotation.comment);
  expect(document.querySelector('[aria-label^="Edit comment"]')).toBeNull();
});
