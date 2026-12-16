/**
 * A button label that switches text (Push → Pushing…) without changing width.
 * `reserve` is the widest text the label shows; its room is kept by a hidden
 * pseudo-element, so the label's text and accessible name stay just `text`.
 */
export function StableLabel(props: { text: string; reserve: string }) {
  return (
    <span class="stable-label" data-reserve={props.reserve}>
      {props.text}
    </span>
  );
}
