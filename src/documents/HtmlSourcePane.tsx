import { Show } from 'solid-js';

/**
 * An HTML document's markup as the file holds it, for reading. It is read-only:
 * the Markdown editor would render the tags as prose and there is no HTML
 * mode in the editor bundle, so changes to the source go through the external
 * editor (the menu keeps "Open in external editor") or the agent.
 */
export function HtmlSourcePane(props: {
  source: string;
  passage?: { start: number; end: number };
}) {
  return (
    <pre class="docws-source" tabindex="0" aria-label="Page source">
      <code>
        <Show when={props.passage} keyed fallback={props.source}>
          {({ start, end }) => (
            <>
              {props.source.slice(0, start)}
              <mark
                ref={(el) =>
                  requestAnimationFrame(() =>
                    el.scrollIntoView({ block: 'center', inline: 'nearest' }),
                  )
                }
              >
                {props.source.slice(start, end)}
              </mark>
              {props.source.slice(end)}
            </>
          )}
        </Show>
      </code>
    </pre>
  );
}
