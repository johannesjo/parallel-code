import { createEffect, ErrorBoundary, on, type JSX } from 'solid-js';
import { Dialog } from './Dialog';
import { PanelCrash } from './PanelCrash';

interface CrashBoundaryProps {
  /** Names the part in its error: "Board crashed". */
  name: string;
  /** Where the error shows: in the part's pane or page, in its bar, or as a dialog over the app. */
  place?: 'pane' | 'bar' | 'dialog';
  /** The width of a pane that has its own; without one it takes the room there is. */
  width?: string;
  /** What the part shows, such as its project, or whether it is open. A change starts it afresh. */
  shows?: unknown;
  /** Closes the page or dialog. */
  onClose?: () => void;
  children: JSX.Element;
}

/**
 * Keeps a crash to one part of the window, which shows the error in its place until the
 * user retries or closes it. The terminals stay outside every one of these: a shell ends
 * when its terminal unmounts, so an error that gets as far as the app's own boundary
 * stops every shell and dev server.
 */
export function CrashBoundary(props: CrashBoundaryProps) {
  // Set while Close rebuilds the part. One that crashes even when closed stays away
  // then, or its error could not be put down.
  let closing = false;
  return (
    <ErrorBoundary
      fallback={(err, reset) => {
        createEffect(on(() => props.shows, reset, { defer: true }));
        if (closing) return null;
        const close = () => {
          closing = true;
          try {
            props.onClose?.();
            reset();
          } finally {
            closing = false;
          }
        };
        const title = `${props.name} crashed`;
        const crash = (style?: JSX.CSSProperties) => (
          <PanelCrash
            err={err}
            title={title}
            row={props.place === 'bar'}
            onRetry={reset}
            onClose={props.onClose && close}
            style={style}
          />
        );
        if (props.place === 'bar') return crash();
        if (props.place === 'dialog')
          return (
            <Dialog open onClose={close} ariaLabel={title}>
              {crash({ background: 'transparent', border: 'none', padding: '0' })}
            </Dialog>
          );
        return (
          <div
            style={{
              flex: props.width ? `0 0 ${props.width}` : '1',
              'min-width': '0',
              height: '100%',
            }}
          >
            {crash()}
          </div>
        );
      }}
    >
      {props.children}
    </ErrorBoundary>
  );
}
