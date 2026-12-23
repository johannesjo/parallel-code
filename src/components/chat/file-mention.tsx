import {
  For,
  Match,
  Show,
  Switch,
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
} from 'solid-js';
import { errMessage } from '../../lib/log';
import { rankPaths } from './fuzzy-match';
import { Highlighted } from './Highlighted';

/** Enough to pick from; more matches mean the name needs another letter. */
const MAX_SHOWN = 50;

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * `@` typed at a word start suggests worktree files matching the word that follows.
 * Choosing one attaches it and drops the typed `@word`; anything else keeps the
 * text, so a literal mention such as `@Component` costs at most an Escape.
 */
export function createFileMention(input: {
  textarea: () => HTMLTextAreaElement | undefined;
  draft: () => string;
  onDraft: (text: string) => void;
  /** The attached files, which are not suggested again. */
  files: () => string[];
  onFiles: (files: string[]) => void;
  listFiles: () => Promise<string[]>;
}) {
  const id = createUniqueId();
  // Where the typed `@` sits in the draft while its suggestions are open.
  const [at, setAt] = createSignal<number>();
  const [caret, setCaret] = createSignal(0);
  const [all, setAll] = createSignal<string[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal('');
  const [active, setActive] = createSignal(0);

  /** The text typed after the `@`, while the caret is still in that word. */
  const query = createMemo(() => {
    const start = at();
    const draft = input.draft();
    if (start === undefined || draft[start] !== '@' || caret() <= start) return undefined;
    const typed = draft.slice(start + 1, caret());
    return /\s/.test(typed) ? undefined : typed;
  });
  // Ending the word (a space, deleting the `@`, sending) ends the suggestions for good.
  createEffect(() => {
    if (query() === undefined) setAt(undefined);
  });
  // A memo, so the reload below runs when the list opens, not on each letter typed.
  const open = createMemo(() => query() !== undefined);

  // Each opening lists the files afresh; until it lands, the last listing stands in.
  createEffect(
    on(open, (opened) => {
      if (!opened) return;
      let live = true;
      onCleanup(() => (live = false));
      batch(() => {
        setLoading(true);
        setError('');
      });
      input
        .listFiles()
        .then((files) => live && setAll(files))
        .catch((err: unknown) => live && setError(errMessage(err)))
        .finally(() => live && setLoading(false));
    }),
  );

  const matches = createMemo(() => {
    const typed = query();
    if (typed === undefined) return [];
    return rankPaths(
      all().filter((file) => !input.files().includes(file)),
      typed,
      MAX_SHOWN,
    );
  });
  createEffect(on(matches, () => setActive(0)));
  const optionId = (index: number) => `${id}-${index}`;
  /** Something is on screen, so Escape is for closing it rather than for the agent. */
  const shown = () => open() && (matches().length > 0 || !!error() || (loading() && !all().length));
  /** The list itself is on screen, not an error in its place. */
  const listed = () => matches().length > 0 && !error();

  function onInput(event: InputEvent & { currentTarget: HTMLTextAreaElement }) {
    const field = event.currentTarget;
    const typedAt = field.selectionStart - 1;
    batch(() => {
      setCaret(field.selectionStart);
      if (event.data === '@' && !/\S/.test(field.value[typedAt - 1] ?? '')) setAt(typedAt);
    });
  }

  /** Follows a caret moved without typing, so leaving the word closes the suggestions. */
  const onCaret = (field: HTMLTextAreaElement) => setCaret(field.selectionStart);

  function choose(file: string) {
    const start = at();
    const typed = query();
    if (start === undefined || typed === undefined) return;
    const draft = input.draft();
    // Text after the caret stays: an `@` typed before an existing word only adds a file.
    let end = start + 1 + typed.length;
    // Between words, the mention's own space goes with it so no double space is left.
    if (/\s/.test(draft[start - 1] ?? ' ') && draft[end] === ' ') end++;
    batch(() => {
      setAt(undefined);
      input.onFiles([...input.files(), file]);
      input.onDraft(draft.slice(0, start) + draft.slice(end));
    });
    // A new draft value moves the caret to the end; put it back where the `@` was.
    // Focus too: a tap on the list can take it on a touch screen.
    const textarea = input.textarea();
    textarea?.focus();
    textarea?.setSelectionRange(start, start);
    setCaret(start);
  }

  /** Handles a key while suggestions show; true when the key was used. */
  function onKeyDown(event: KeyboardEvent): boolean {
    if (!shown() || event.isComposing) return false;
    const list = matches();
    const plain = !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey);
    if (event.key === 'Escape') setAt(undefined);
    // Only a list on screen takes keys, never one hidden behind an error.
    else if (!listed()) return false;
    else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && plain) {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((active() + step + list.length) % list.length);
      document.getElementById(optionId(active()))?.scrollIntoView({ block: 'nearest' });
    } else if ((event.key === 'Enter' || event.key === 'Tab') && plain)
      choose((list[active()] ?? list[0]).path);
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return {
    listId: id,
    /** True while the caret is in an `@` word, whether or not files are listed yet. */
    open,
    matches,
    active,
    optionId,
    choose,
    shown,
    listed,
    loading: () => loading() && !all().length,
    error,
    activeId: () => (listed() ? optionId(active()) : undefined),
    onInput,
    onCaret,
    onKeyDown,
  };
}

type FileMention = ReturnType<typeof createFileMention>;

/** The file suggestions, above the message box like the command list. */
export function MentionList(props: { mention: FileMention }) {
  return (
    <Show when={props.mention.shown()}>
      <Switch>
        <Match when={props.mention.error()}>
          {(error) => (
            <p role="alert" class="chat-mention-status">
              {error()}
            </p>
          )}
        </Match>
        <Match when={props.mention.loading()}>
          <p role="status" class="chat-mention-status">
            Loading files…
          </p>
        </Match>
        <Match when={props.mention.matches().length}>
          <ul id={props.mention.listId} role="listbox" aria-label="Files" class="chat-command-list">
            <For each={props.mention.matches()}>
              {(match, index) => {
                const name = fileName(match.path);
                const nameStart = match.path.length - name.length;
                return (
                  <li
                    id={props.mention.optionId(index())}
                    role="option"
                    title={match.path}
                    aria-selected={index() === props.mention.active()}
                    // Keep focus in the composer, as a click on the list is a completion.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => props.mention.choose(match.path)}
                  >
                    <span>
                      <Highlighted text={name} ranges={match.ranges} offset={nameStart} />
                    </span>
                    <small>
                      <Highlighted
                        text={match.path.slice(0, Math.max(nameStart - 1, 0))}
                        ranges={match.ranges}
                      />
                    </small>
                  </li>
                );
              }}
            </For>
          </ul>
        </Match>
      </Switch>
    </Show>
  );
}
