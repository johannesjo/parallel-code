import { batch, createEffect, createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import { isUnderAnotherDialog } from '../../lib/dialog-stack';
import type { SettingsTab } from '../../store/types';
import { flash } from '../cards/flash';
import type { DialogTab } from '../DialogTabs';
import { SearchIcon } from '../icons';
import { findSettings, settingsPage, type FoundSetting } from './settings-search';
import './settings-search.css';

/** Fields that letters go to; on a checkbox or slider they do nothing, so there they can search. */
const TAKES_LETTERS = 'input:not([type="checkbox"], [type="range"]), select, textarea';

/** Goes to a setting on the tab now shown, ready to be changed, and points it out. */
function revealSetting(element: HTMLElement): void {
  // The chosen one of a group of buttons, else the first field. With every field
  // disabled the setting itself takes the focus, so the keyboard still ends up there.
  let target =
    element.querySelector<HTMLElement>('[aria-pressed="true"]') ??
    element.querySelector<HTMLElement>(':is(input, select, textarea, button):not(:disabled)');
  if (!target) {
    element.tabIndex = -1;
    target = element;
  }
  // A setting taller than the page, such as the themes: what has the focus has to be in view.
  const view = element.closest('[role="tabpanel"]')?.clientHeight ?? 0;
  const shown = element.offsetHeight > view ? target : element;
  shown.scrollIntoView({ block: shown.offsetHeight > view ? 'start' : 'center' });
  target.focus({ preventScroll: true });
  flash(element);
}

/** A search over the settings of all tabs. It lasts until one is chosen or the dialog closes. */
export function createSettingsSearch(options: {
  tabs: DialogTab<SettingsTab>[];
  open: () => boolean;
  showTab: (tab: SettingsTab) => void;
}) {
  const listId = createUniqueId();
  const [query, setQuery] = createSignal('');
  // The same settings again leave the list alone: a row must not go from under the pointer.
  const [found, setFound] = createSignal<FoundSetting[]>([], {
    equals: (a, b) => a.length === b.length && a.every((s, i) => s.element === b[i].element),
  });
  const [selected, setSelected] = createSignal(0);
  const [field, setField] = createSignal<HTMLInputElement>();
  const clear = () => setQuery('');

  // An effect, because the tabs mounted for the search are only then on the page.
  createEffect(() => {
    const typed = query();
    setFound(findSettings(options.tabs, typed));
    setSelected(0);
    if (!typed.trim()) return;
    // Some settings show only once their page has loaded something, so it is read again then.
    const observer = new MutationObserver(() => {
      const chosen = found()[selected()]?.element;
      const next = findSettings(options.tabs, typed);
      batch(() => {
        setFound(next);
        setSelected(
          Math.max(
            0,
            next.findIndex((setting) => setting.element === chosen),
          ),
        );
      });
    });
    for (const page of options.tabs.map(settingsPage))
      if (page) observer.observe(page, { childList: true, characterData: true, subtree: true });
    onCleanup(() => observer.disconnect());
  });

  // Typing searches wherever the focus is, other than in a text field. Escape ends the
  // search before it closes the dialog: hence the capture phase, ahead of the dialog.
  createEffect(() => {
    if (!options.open()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || isUnderAnotherDialog(field())) return;
      if (e.key === 'Escape' && query()) {
        e.preventDefault();
        clear();
        return;
      }
      if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest(TAKES_LETTERS)) return;
      if (e.key === '/') e.preventDefault();
      field()?.focus();
    };
    document.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => {
      document.removeEventListener('keydown', onKeyDown, true);
      clear();
    });
  });

  return {
    listId,
    optionId: (index: number) => `${listId}-${index}`,
    query,
    setQuery,
    clear,
    /** Whether the results are shown in place of a tab. */
    active: () => query().trim() !== '',
    found,
    selected,
    setSelected,
    setField,
    choose(setting: FoundSetting) {
      // In one step, so its tab stays mounted and the element found is the one shown.
      batch(() => {
        clear();
        options.showTab(setting.tab);
      });
      revealSetting(setting.element);
    },
  };
}

type SettingsSearch = ReturnType<typeof createSettingsSearch>;

export function SettingsSearchField(props: { search: SettingsSearch }) {
  function onKeyDown(e: KeyboardEvent) {
    if (e.isComposing || !props.search.active()) return;
    const found = props.search.found();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      if (found.length)
        props.search.setSelected((props.search.selected() + step + found.length) % found.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const setting = found[props.search.selected()];
      if (setting) props.search.choose(setting);
    }
  }

  return (
    <span class="settings-search">
      <SearchIcon size={14} />
      <input
        ref={(el) => props.search.setField(el)}
        type="search"
        class="settings-search-input"
        role="combobox"
        aria-label="Search settings"
        aria-keyshortcuts="/"
        aria-autocomplete="list"
        aria-expanded={props.search.active()}
        aria-controls={props.search.active() ? props.search.listId : undefined}
        aria-activedescendant={
          props.search.found().length ? props.search.optionId(props.search.selected()) : undefined
        }
        placeholder="Search settings"
        spellcheck={false}
        value={props.search.query()}
        onInput={(e) => props.search.setQuery(e.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
    </span>
  );
}

/** The settings found, in the place of a tab's content. */
export function SettingsSearchResults(props: { search: SettingsSearch }) {
  createEffect(() => {
    if (!props.search.found().length) return;
    document
      .getElementById(props.search.optionId(props.search.selected()))
      ?.scrollIntoView({ block: 'nearest' });
  });

  return (
    <div class="settings-search-results" data-dialog-scroll>
      <ul id={props.search.listId} role="listbox" aria-label="Matching settings">
        <For each={props.search.found()}>
          {(setting, index) => (
            <li
              id={props.search.optionId(index())}
              role="option"
              aria-selected={index() === props.search.selected()}
              class="task-switcher-option settings-search-option"
              onMouseMove={() => props.search.setSelected(index())}
              onClick={() => props.search.choose(setting)}
            >
              <span class="task-switcher-name">{setting.label}</span>
              <span class="task-switcher-detail">{setting.place}</span>
            </li>
          )}
        </For>
      </ul>
      <Show when={props.search.found().length === 0}>
        <p role="status" class="task-switcher-empty">
          No setting matches.
        </p>
      </Show>
    </div>
  );
}
