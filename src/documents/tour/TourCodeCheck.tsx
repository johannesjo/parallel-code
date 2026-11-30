import type { JSX } from 'solid-js';
import type { DocTour } from './create-doc-tour';

const WHAT_IT_DOES =
  'Also check what the document says against the code, and note what is out of date. A larger, costlier tour.';

/**
 * The choice made before a tour starts: have it read the repository too. It
 * sits beside the entry button, off, so one click still starts a plain tour.
 */
export function TourCodeCheck(props: { tour: DocTour; style?: JSX.CSSProperties }): JSX.Element {
  const title = (): string => {
    if (props.tour.codeCheckUnavailable()) return props.tour.codeCheckUnavailable();
    return props.tour.active() ? 'Applies to the next tour you start.' : WHAT_IT_DOES;
  };
  return (
    <label class="docws-toggle docws-tour-check" title={title()} style={props.style}>
      <input
        type="checkbox"
        checked={props.tour.checksCode()}
        // The choice belongs to the tour being started; it cannot change under a running one.
        disabled={props.tour.active() || props.tour.codeCheckUnavailable() !== ''}
        onChange={(event) => props.tour.setCodeCheck(event.currentTarget.checked)}
      />
      Check against the code
    </label>
  );
}
