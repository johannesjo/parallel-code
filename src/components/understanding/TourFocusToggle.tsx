import { CollapseAltIcon } from '../icons';
import { TourIconButton } from './TourIconButton';

/**
 * Switches a tour between its cards and its focus view, where it plays on
 * what it explains: a plan on its text, an agent's on a page of its cards. Pressed
 * while the focus view is on.
 */
export function TourFocusToggle(props: {
  focus: boolean;
  onToggle: () => void;
  /** What the focus view plays on, as the tooltip names it: "the text", "its own page". */
  stage: string;
}) {
  return (
    <TourIconButton
      label="Focus view"
      tooltip={props.focus ? 'Back to cards' : `Focus view: play the tour on ${props.stage}`}
      pressed={props.focus}
      onClick={() => props.onToggle()}
    >
      {/* The task focus mode's icon; the stacked layers already mean "go deeper". */}
      <CollapseAltIcon size={14} />
    </TourIconButton>
  );
}
