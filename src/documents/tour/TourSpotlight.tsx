import { Show } from 'solid-js';
import { px, type Box, type Leader } from './placement';

/**
 * A tour's spotlight: the pane dimmed but for a hole over what the current
 * stop explains, and the leader line from the balloon to that hole. Nothing
 * dims while the stop is out of the pane. Belongs in a `.doc-tour` layer.
 */
export function TourSpotlight(props: {
  /** Unknown until the pane is measured. */
  frame: { pane: Box; spot: Box | null; leader: Leader | null } | undefined;
}) {
  return (
    <>
      <Show when={props.frame}>
        {(f) => (
          <div
            class="doc-tour-scrim"
            style={{
              left: px(f().pane.left),
              top: px(f().pane.top),
              width: px(f().pane.right - f().pane.left),
              height: px(f().pane.bottom - f().pane.top),
            }}
          >
            <Show when={f().spot}>
              {(spot) => (
                <div
                  class="doc-tour-hole"
                  style={{
                    transform: `translate(${px(spot().left - f().pane.left)}, ${px(spot().top - f().pane.top)})`,
                    width: px(spot().right - spot().left),
                    height: px(spot().bottom - spot().top),
                  }}
                />
              )}
            </Show>
          </div>
        )}
      </Show>
      <svg class="doc-tour-leader" aria-hidden="true">
        {/* Hidden, not removed: showing it again replays the draw, a scroll does not. */}
        <g style={{ display: props.frame?.leader ? undefined : 'none' }}>
          <path pathLength="1" d={props.frame?.leader?.path ?? ''} />
          <circle
            class="doc-tour-ring"
            r="5.5"
            cx={props.frame?.leader?.end.x}
            cy={props.frame?.leader?.end.y}
          />
          <circle
            class="doc-tour-dot"
            r="2"
            cx={props.frame?.leader?.end.x}
            cy={props.frame?.leader?.end.y}
          />
        </g>
      </svg>
    </>
  );
}
