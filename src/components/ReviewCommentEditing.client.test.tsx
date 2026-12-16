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
const host = () => document.body;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

/**
 * Starts editing the comment, then presses Escape in the field. Returns
 * whether the Escape reached the document unhandled: the viewer's dialog
 * listens there, and closes on it.
 */
function escapeWhileEditing(): boolean {
  const comment = [...host().querySelectorAll('div')].find(
    (el) => el.textContent === annotation.comment,
  );
  if (!comment) throw new Error('No comment to edit');
  comment.click();
  const field = host().querySelector('input');
  if (!field) throw new Error('No field to edit the comment in');
  field.value = 'A changed comment';
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  let unhandled = false;
  const dialog = (e: KeyboardEvent) => {
    if (e.key === 'Escape') unhandled = !e.defaultPrevented;
  };
  document.addEventListener('keydown', dialog);
  field.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  document.removeEventListener('keydown', dialog);
  return unhandled;
}

describe('editing a review comment', () => {
  it('in the diff, cancels on Escape without closing the viewer or saving', () => {
    const onUpdate = vi.fn();
    dispose = render(
      () => <ReviewCommentCard annotation={annotation} onDismiss={vi.fn()} onUpdate={onUpdate} />,
      host(),
    );
    expect(escapeWhileEditing()).toBe(false);
    expect(host().querySelector('input')).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('in the sidebar, cancels on Escape without closing the viewer or saving', () => {
    const onUpdate = vi.fn();
    dispose = render(
      () => (
        <ReviewSidebar
          annotations={[annotation]}
          findings={[]}
          selectedFindingIds={new Set()}
          canSubmit
          submitting={false}
          onDismiss={vi.fn()}
          onUpdate={onUpdate}
          onScrollTo={vi.fn()}
          onSubmit={vi.fn()}
          onFindingSelected={vi.fn()}
          onFindingDismiss={vi.fn()}
          onFindingScrollTo={vi.fn()}
        />
      ),
      host(),
    );
    expect(escapeWhileEditing()).toBe(false);
    expect(host().querySelector('input')).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
