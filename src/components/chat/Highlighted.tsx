import { For } from 'solid-js';
import { highlightParts, type MatchRange } from './fuzzy-match';

/**
 * `text` with the letters a suggestion matched marked. `offset` is where `text` starts
 * in the string the ranges index into, e.g. a file name within its path.
 */
export function Highlighted(props: {
  text: string;
  ranges: readonly MatchRange[];
  offset?: number;
}) {
  return (
    <For each={highlightParts(props.text, props.ranges, props.offset ?? 0)}>
      {(part) => (part.hit ? <mark>{part.text}</mark> : part.text)}
    </For>
  );
}
