import { For, Match, Switch } from 'solid-js';
import type { SlotType } from '../../../lib/card-slots';

/** What the editor calls each slot type; the ids are what cards store and agents publish. */
export const SLOT_TYPE_NAMES: Record<SlotType, string> = {
  line: 'Line',
  text: 'Text block',
  stat: 'Number',
  score: 'Score',
  items: 'List',
  checklist: 'Checklist',
  status: 'Status list',
  scores: 'Score list',
};

/** Single values on the first row, lists below them. */
const TYPE_ORDER: readonly SlotType[] = [
  'line',
  'text',
  'stat',
  'score',
  'items',
  'checklist',
  'status',
  'scores',
];
/** Tiles per row, for the arrow keys; the grid in card-editor.css has as many. */
const COLUMNS = 4;

const KEY_STEPS: Partial<Record<string, number>> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: COLUMNS,
  ArrowUp: -COLUMNS,
};

/** A line of text, drawn as a bar. */
function Bar(props: { x: number; y: number; width: number; faint?: boolean }) {
  return (
    <rect
      x={props.x}
      y={props.y}
      width={props.width}
      height="2"
      rx="1"
      opacity={props.faint ? 0.45 : 1}
    />
  );
}

/** What a slot of the type looks like in a card, in a few strokes. */
export function SlotTypeGlyph(props: { type: SlotType }) {
  return (
    <svg width="36" height="22" viewBox="0 0 36 22" fill="currentColor" aria-hidden="true">
      <Switch>
        <Match when={props.type === 'line'}>
          <Bar x={4} y={10} width={28} />
        </Match>
        <Match when={props.type === 'text'}>
          <rect
            x="2.5"
            y="1.5"
            width="31"
            height="19"
            rx="3"
            fill="none"
            stroke="currentColor"
            opacity="0.45"
          />
          <Bar x={7} y={6} width={21} />
          <Bar x={7} y={10} width={17} />
          <Bar x={7} y={14} width={20} />
        </Match>
        <Match when={props.type === 'stat'}>
          <text x="18" y="17" text-anchor="middle" font-size="17" font-weight="600">
            6
          </text>
        </Match>
        <Match when={props.type === 'score'}>
          <text x="18" y="12" text-anchor="middle" font-size="12" font-weight="600">
            78
          </text>
          <Bar x={6} y={17} width={24} faint />
          <Bar x={6} y={17} width={18} />
        </Match>
        <Match when={props.type === 'items'}>
          <circle cx="6" cy="5" r="1.5" />
          <circle cx="6" cy="11" r="1.5" />
          <circle cx="6" cy="17" r="1.5" />
          <Bar x={11} y={4} width={20} />
          <Bar x={11} y={10} width={15} />
          <Bar x={11} y={16} width={18} />
        </Match>
        <Match when={props.type === 'checklist'}>
          <g fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M4 5l1.5 1.5L8.5 3" />
            <path d="M4 11l1.5 1.5L8.5 9" />
          </g>
          <circle cx="6" cy="17" r="1.2" />
          <Bar x={12} y={4} width={16} faint />
          <Bar x={12} y={10} width={19} faint />
          <Bar x={12} y={16} width={14} />
        </Match>
        <Match when={props.type === 'status'}>
          <circle cx="6" cy="5" r="2" />
          <circle cx="6" cy="11" r="1.5" fill="none" stroke="currentColor" />
          <circle cx="6" cy="17" r="2" />
          <Bar x={11} y={4} width={11} />
          <Bar x={11} y={10} width={9} />
          <Bar x={11} y={16} width={12} />
          <Bar x={27} y={4} width={5} faint />
          <Bar x={27} y={10} width={5} faint />
          <Bar x={27} y={16} width={5} faint />
        </Match>
        <Match when={props.type === 'scores'}>
          <g font-size="11" font-weight="600">
            <text x="2" y="12">
              86
            </text>
            <text x="20" y="12">
              54
            </text>
          </g>
          <Bar x={2} y={16} width={13} faint />
          <Bar x={20} y={16} width={13} faint />
        </Match>
      </Switch>
    </svg>
  );
}

/** Every slot type as a tile that shows its look, so none has to be tried to be known. */
export function SlotTypePicker(props: {
  type: SlotType;
  /** Id of the visible label naming the group. */
  labelledBy: string;
  onPick: (type: SlotType) => void;
}) {
  const tiles: HTMLButtonElement[] = [];
  const pick = (type: SlotType) => type !== props.type && props.onPick(type);
  return (
    <div class="card-editor-types" role="radiogroup" aria-labelledby={props.labelledBy}>
      <For each={TYPE_ORDER}>
        {(type, index) => (
          <button
            ref={(el) => (tiles[index()] = el)}
            type="button"
            role="radio"
            aria-checked={props.type === type}
            data-slot-type={type}
            tabIndex={props.type === type ? 0 : -1}
            onClick={() => pick(type)}
            onKeyDown={(e) => {
              const step = KEY_STEPS[e.key];
              // With Alt it moves the slot, as everywhere in its settings.
              if (!step || e.altKey) return;
              e.preventDefault();
              const next = (index() + step + TYPE_ORDER.length) % TYPE_ORDER.length;
              pick(TYPE_ORDER[next]);
              tiles[next]?.focus();
            }}
          >
            <SlotTypeGlyph type={type} />
            <span>{SLOT_TYPE_NAMES[type]}</span>
          </button>
        )}
      </For>
    </div>
  );
}
