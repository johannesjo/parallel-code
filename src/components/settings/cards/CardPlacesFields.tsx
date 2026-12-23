import { For, Show } from 'solid-js';
import { fillsOnItsOwn } from '../../../lib/cards';
import { codeProjects } from '../../../store/projects';
import type { CardDraft } from './card-draft';
import { CardCheckbox } from './CardCheckbox';

/** Where the card shows: in which projects, and beyond the cards themselves. */
export function CardPlacesFields(props: { card: CardDraft }) {
  const draft = () => props.card.draft;
  return (
    <>
      <div class="card-editor-field card-editor-field-top" role="group" aria-label="Projects">
        <span class="card-editor-label">Projects</span>
        <span class="card-editor-checks">
          {/* Documents are not projects the user set up. */}
          <For each={codeProjects()}>
            {(project) => (
              <CardCheckbox
                checked={draft().projects?.[project.id] ?? draft().enabled}
                onChange={(on) => props.card.setProject(project.id, on)}
              >
                {project.name}
              </CardCheckbox>
            )}
          </For>
        </span>
      </div>
      {/* Confidence has its own place in Finish, the review, and waits for a rating by itself. */}
      <Show when={!draft().builtIn}>
        <div class="card-editor-field card-editor-field-top" role="group" aria-label="Show">
          <span class="card-editor-label">Show</span>
          <span class="card-editor-checks">
            <CardCheckbox
              checked={!!draft().showAtFinish}
              onChange={(on) => props.card.setSwitch('showAtFinish', on)}
            >
              In the Finish dialog
            </CardCheckbox>
            {/* A card that fills only when run would stay hidden, its Run button with it. */}
            <Show when={fillsOnItsOwn(draft().source)}>
              <CardCheckbox
                checked={!!draft().hideEmpty}
                onChange={(on) => props.card.setSwitch('hideEmpty', on)}
              >
                Only once it has values
              </CardCheckbox>
            </Show>
            <CardCheckbox
              wide
              checked={!!draft().mini}
              title="The card's name and its one-line summary"
              onChange={(on) => props.card.setSwitch('mini', on)}
            >
              As a summary below the task title
            </CardCheckbox>
          </span>
        </div>
      </Show>
    </>
  );
}
