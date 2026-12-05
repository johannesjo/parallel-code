import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  type JSX,
} from 'solid-js';
import { getPanelUserSize, setPanelUserSize, deletePanelUserSize } from '../store/store';

export interface PanelChild {
  id: string;
  content: () => JSX.Element;
  minSize?: number;
  /** Starting flex-basis (px) for non-absorbers without a user-pinned size.
   *  Without this, non-absorbers fall back to `auto` (content-sized), which
   *  in horizontal splits lets wide intrinsic content push the column far
   *  past its min. Use whenever content-driven sizing would surprise. A
   *  number is px; a string is used verbatim as a CSS length. */
  defaultSize?: number | string;
  /** Maximum content-driven size for non-absorbers without a user-pinned size.
   *  A number is treated as px; a string is used verbatim as a CSS length
   *  (e.g. `min(400px, 33vh)`). User drag pins intentionally ignore this so a
   *  panel can still be made larger when desired. */
  maxAutoSize?: number | string;
  /** Reactive. When true, the child stays content-sized: no user-pin lookup,
   *  no drag-time override, and drags adjacent to it route the freed space
   *  through the layout absorber. Use for panels whose intrinsic height is
   *  smaller than their pinned size would be (e.g., a toolbar that collapses
   *  when its body is empty), so a stale pin can't leave a visible gap. */
  noPin?: () => boolean;
  /** Reactive. When true, the child is user-collapsed to its header row:
   *  sized and dragged around exactly like a `noPin` child, except its saved
   *  pin is preserved — the stale-pin cleanup never deletes a collapsed
   *  child's pin (nor a sibling's while it is only the sole absorber because
   *  `absorberIds` rerouted around the collapse), so expanding restores the
   *  dragged size instead of the default. */
  collapsed?: () => boolean;
  /** Relative flex-grow weight among absorbers. Defaults to 1 (equal share).
   *  Ignored on non-absorbers. Use a smaller value to give an absorber less
   *  space than its siblings, e.g. 0.5 so the AI terminal gets ~2/3. */
  absorberWeight?: number;
  /** Accessible name for the keyboard-resizable separator that controls this
   *  child. A handle takes the label of its fixed (non-absorber) neighbour, the
   *  side the arrow keys resize, so label the pinnable pane, e.g. 'Resize
   *  agent pane'. Ignored on absorbers and on drag-only handles. */
  resizeLabel?: string;
}

interface ResizablePanelProps {
  direction: 'horizontal' | 'vertical';
  children: PanelChild[];
  /** Persist drag sizes under `${persistKey}:${childId}` (pixels for fixed
   *  children, relative weights for multiple absorbers). */
  persistKey?: string;
  /** IDs of the children that flex-absorb remaining space. Defaults to the
   *  last child. Multiple entries split remaining space equally via
   *  `flex: 1 1 0` on each. A sole absorber stays flexible; multiple absorbers
   *  save their proportions together after a drag. */
  absorberIds?: string[];
  class?: string;
  style?: JSX.CSSProperties;
}

const KEYBOARD_STEP = 24;

const roundOrUndefined = (n: number | undefined) => (n === undefined ? undefined : Math.round(n));

export function ResizablePanel(props: ResizablePanelProps) {
  const [draggingIdx, setDraggingIdx] = createSignal<number | null>(null);
  // Bumped when sizes may have changed so aria values re-read the layout.
  const [measureTick, setMeasureTick] = createSignal(0);
  const refreshMeasures = () => setMeasureTick((n) => n + 1);
  // Nothing is measurable until the tree is attached; re-read then and whenever
  // the container resizes (window resize or an ancestor layout change).
  let rootEl: HTMLDivElement | undefined;
  onMount(() => {
    refreshMeasures();
    if (typeof ResizeObserver === 'undefined' || !rootEl) return;
    const observer = new ResizeObserver(refreshMeasures);
    observer.observe(rootEl);
    onCleanup(() => observer.disconnect());
  });
  const [dragOverride, setDragOverride] = createSignal<Record<string, number>>({});
  /** Stable per-ID refs so drag measurement survives dynamic children changes. */
  const wrapperRefs = new Map<string, HTMLDivElement>();
  let cancelDrag: (() => void) | undefined;
  onCleanup(() => cancelDrag?.());
  createEffect(
    on(
      () => [props.direction, props.persistKey, ...props.children.map((child) => child.id)],
      () => cancelDrag?.(),
    ),
  );

  const isHorizontal = () => props.direction === 'horizontal';

  const absorberSet = createMemo((): Set<string> => {
    const ids = props.absorberIds;
    if (ids && ids.length > 0) return new Set(ids);
    const last = props.children[props.children.length - 1];
    return last ? new Set([last.id]) : new Set();
  });
  const isAbsorber = (childId: string) => absorberSet().has(childId);

  const isCollapsed = (child: PanelChild) => child.collapsed?.() === true;
  /** Content-sized for sizing/drag purposes: pinned sizes do not apply. A
   *  collapsed child differs from a `noPin` one only in pin preservation
   *  (see the cleanup effect below). */
  const isContentSized = (child: PanelChild) => child.noPin?.() === true || isCollapsed(child);

  const keyFor = (childId: string): string | null =>
    props.persistKey ? `${props.persistKey}:${childId}` : null;

  /** Sole absorbers and noPin children must never carry a persisted pin —
   *  the drag-release path refuses to write one, but legacy data, renamed
   *  absorbers, or a child that just turned noPin (e.g., last terminal closed
   *  with a pin still in the store) can leave stale entries behind. Detect
   *  and delete so the store self-heals instead of silently diverging from
   *  what the user sees.
   *
   *  Multi-absorber panels store pin values as flex-grow ratios (all absorbers
   *  pinned after a drag). If only ONE absorber carries a pin while the others
   *  are unpinned, it's a stale pixel value from before the child was promoted
   *  to absorber status — treat it as stale to prevent a 300:1 ratio that
   *  would starve every other absorber.
   *
   *  Collapsed children are exempt: their pin is merely inapplicable while
   *  collapsed (styling treats them like `noPin`), and deleting it would lose
   *  the dragged size on expand. The same deferral covers a sibling that is
   *  sole absorber only because `absorberIds` rerouted around a collapsed
   *  section — its pin is a legitimate fixed size again once expanded. The
   *  self-heal resumes as soon as nothing in the panel is collapsed. */
  createEffect(() => {
    const absorbers = absorberSet();
    const stale: string[] = [];

    // For multi-absorber panels, count how many absorbers are currently pinned.
    // If exactly one is pinned it's asymmetric (stale pixel value), so clear it.
    // A collapsed absorber's pin is dormant, not part of the live split:
    // counting it would fake an asymmetric ratio and purge a sibling that is
    // pinned legitimately (see the deferral below).
    let pinnedAbsorberCount = 0;
    if (absorbers.size > 1) {
      for (const child of props.children) {
        if (!absorbers.has(child.id) || isCollapsed(child)) continue;
        const key = keyFor(child.id);
        if (key && getPanelUserSize(key) !== undefined) pinnedAbsorberCount++;
      }
    }
    const asymmetricAbsorberPin = absorbers.size > 1 && pinnedAbsorberCount === 1;
    const anyCollapsed = props.children.some((child) => isCollapsed(child));

    for (const child of props.children) {
      // A collapsed child's pin is preserved for the expand; styling ignores
      // it meanwhile, so keeping it cannot diverge from what is shown.
      if (isCollapsed(child)) continue;
      const isSoleAbsorber = absorbers.size === 1 && absorbers.has(child.id);
      const noPin = child.noPin?.() === true;
      const isStaleAsymmetric = asymmetricAbsorberPin && absorbers.has(child.id);
      if (!isSoleAbsorber && !noPin && !isStaleAsymmetric) continue;
      // While a sibling is collapsed, both verdicts can be artifacts of the
      // collapse: a sole absorber because absorberIds rerouted around it, or
      // an "asymmetric" split because a collapsed absorber's pin was not
      // counted. Neither pin is stale, so both self-heals wait for expand.
      if ((isSoleAbsorber || isStaleAsymmetric) && anyCollapsed) continue;
      const key = keyFor(child.id);
      if (key && getPanelUserSize(key) !== undefined) stale.push(key);
    }
    if (stale.length > 0) deletePanelUserSize(stale);
  });

  function childStyle(child: PanelChild): JSX.CSSProperties {
    const noPin = isContentSized(child);
    // noPin/collapsed children can't be sized by drag override or persisted
    // pin — they stay content-sized so an empty inner state can't leave a
    // visible gap (a collapsed child's pin is ignored here, kept for expand).
    const key = keyFor(child.id);
    const raw = noPin
      ? undefined
      : (dragOverride()[child.id] ?? (key ? getPanelUserSize(key) : undefined));
    const pinned = raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : undefined;
    const dim = isHorizontal() ? 'width' : 'height';
    const minDim = isHorizontal() ? 'min-width' : 'min-height';
    const maxDim = isHorizontal() ? 'max-width' : 'max-height';
    const min = child.minSize ?? 0;

    if (pinned !== undefined) {
      // Drag override uses pixel-precise flex for live visual feedback.
      // Persisted pins on absorbers use flex-grow ratio so they scale when the
      // container resizes (e.g. notes/changed-files in a horizontal split that
      // should stay proportional with the window).
      if (isAbsorber(child.id) && dragOverride()[child.id] === undefined) {
        return {
          flex: `${pinned} 1 0`,
          [minDim]: `${min}px`,
          overflow: 'hidden',
        };
      }
      return {
        flex: `0 ${isHorizontal() ? 1 : 0} ${pinned}px`,
        [dim]: `${pinned}px`,
        [minDim]: `${min}px`,
        overflow: 'hidden',
      };
    }
    if (isAbsorber(child.id)) {
      const fg = child.absorberWeight ?? 1;
      return {
        flex: `${fg} 1 0`,
        [minDim]: `${min}px`,
        overflow: 'hidden',
      };
    }
    if (child.defaultSize !== undefined) {
      const size =
        typeof child.defaultSize === 'number' ? `${child.defaultSize}px` : child.defaultSize;
      return {
        'flex-grow': '0',
        'flex-shrink': isHorizontal() ? '1' : '0',
        'flex-basis': size,
        [dim]: size,
        [minDim]: `${min}px`,
        overflow: 'hidden',
      };
    }
    return {
      flex: '0 0 auto',
      [minDim]: `${min}px`,
      ...(child.maxAutoSize !== undefined
        ? {
            [maxDim]:
              typeof child.maxAutoSize === 'number' ? `${child.maxAutoSize}px` : child.maxAutoSize,
            // A content-sized cell has no definite size, so a child's
            // `height: 100%` can't resolve and taller content would be clipped
            // at the cap. As a flex column the cell shrinks the child to fit.
            display: 'flex',
            'flex-direction': 'column',
          }
        : {}),
      overflow: 'hidden',
    };
  }

  function measureWrapper(childId: string): number {
    const el = wrapperRefs.get(childId);
    if (!el) return 0;
    return isHorizontal() ? el.getBoundingClientRect().width : el.getBoundingClientRect().height;
  }

  const isPinnable = (child: PanelChild | undefined): child is PanelChild =>
    !!child && !isAbsorber(child.id) && !isContentSized(child);

  /** The sole absorber at or after `fromIdx`, when it can flex. */
  function absorberFrom(fromIdx: number): PanelChild | undefined {
    if (absorberSet().size !== 1) return undefined;
    const absorber = props.children.slice(fromIdx).find((c) => isAbsorber(c.id));
    return absorber && !isContentSized(absorber) ? absorber : undefined;
  }

  const roomAboveMin = (child: PanelChild) =>
    Math.max(0, measureWrapper(child.id) - (child.minSize ?? 0));

  /** Space a drag may take from the sole absorber once the fixed child below
   *  the handle reaches its minimum, so growing one pane (e.g. changed files)
   *  keeps going into the flexible pane further down (the terminals) instead
   *  of stopping. The absorber shrinks on its own via `flex: 1 1 0`. */
  function cascadeRoom(handleIdx: number): number {
    const left = props.children[handleIdx];
    const right = props.children[handleIdx + 1];
    if (!isPinnable(left) || !isPinnable(right)) return 0;
    const absorber = absorberFrom(handleIdx + 2);
    return absorber ? roomAboveMin(absorber) : 0;
  }

  /** The mirror case: once the fixed child above the handle reaches its
   *  minimum, keep shrinking the pinnable pane before it (notes at minimum
   *  shrink changed files), handing the space to the absorber below. */
  function cascadeAbove(handleIdx: number) {
    const before = props.children[handleIdx - 1];
    if (!isPinnable(before) || !isPinnable(props.children[handleIdx])) return undefined;
    if (!absorberFrom(handleIdx + 1)) return undefined;
    return { child: before, start: measureWrapper(before.id), room: roomAboveMin(before) };
  }

  function beginDrag(handleIdx: number, e: MouseEvent) {
    if (e.button !== 0) return;
    cancelDrag?.();
    e.preventDefault();
    const leftChild = props.children[handleIdx];
    const rightChild = props.children[handleIdx + 1];
    if (!leftChild || !rightChild) return;

    const leftIsAbs = isAbsorber(leftChild.id);
    const rightIsAbs = isAbsorber(rightChild.id);
    const leftContentSized = isContentSized(leftChild);
    const rightContentSized = isContentSized(rightChild);

    setDraggingIdx(handleIdx);
    const startPos = isHorizontal() ? e.clientX : e.clientY;
    const startLeft = measureWrapper(leftChild.id);
    const startRight = measureWrapper(rightChild.id);
    const leftMin = leftChild.minSize ?? 0;
    const rightMin = rightChild.minSize ?? 0;
    let latestLeft = startLeft;
    let latestRight = startRight;
    const absorberSizes: Record<string, number> = {};
    for (const child of props.children) {
      if (isAbsorber(child.id) && !isContentSized(child)) {
        absorberSizes[child.id] = measureWrapper(child.id);
      }
    }

    // When one side is noPin its size stays fixed at content. If the layout
    // absorber is a *separate* child elsewhere in the tree, the freed space
    // flows through it — measure up front so the drag can clamp by its
    // minSize. If the absorber is the noPin side's neighbor (sole-absorber +
    // noPin in the same child, e.g. split-mode shell-section), no rerouted
    // absorber is needed; the drag still works because the neighbor's flex:1 1 0
    // grows/shrinks naturally and the other side's own minSize covers clamps.
    let absorberStart = 0;
    let absorberMin = 0;
    let reroutedAbsorberId: string | undefined;
    if (leftContentSized || rightContentSized) {
      for (const c of props.children) {
        if (c.id === leftChild.id || c.id === rightChild.id) continue;
        if (isAbsorber(c.id)) {
          absorberStart = measureWrapper(c.id);
          absorberMin = c.minSize ?? 0;
          reroutedAbsorberId = c.id;
          break;
        }
      }
    }
    const soleAbs = absorberSet().size === 1;
    const cascade = cascadeRoom(handleIdx);
    const above = cascadeAbove(handleIdx);
    let latestAbove: number | undefined;

    const onMove = (ev: MouseEvent) => {
      let delta = (isHorizontal() ? ev.clientX : ev.clientY) - startPos;
      const aboveRoom = above?.room ?? 0;
      if (!leftContentSized && startLeft + delta < leftMin - aboveRoom) {
        delta = leftMin - aboveRoom - startLeft;
      }
      if (!rightContentSized && startRight - delta < rightMin - cascade) {
        delta = startRight - rightMin + cascade;
      }
      // Absorber clamps when noPin reroutes the delta through it. With
      // rightContentSized the absorber gives up `delta`; with leftContentSized it absorbs
      // `-delta`. Either way the absorber must stay above its minSize.
      if (rightContentSized && reroutedAbsorberId && absorberStart - delta < absorberMin) {
        delta = absorberStart - absorberMin;
      }
      if (leftContentSized && reroutedAbsorberId && absorberStart + delta < absorberMin) {
        delta = absorberMin - absorberStart;
      }
      // Past the left child's minimum the pane above it gives up the rest.
      latestLeft = above
        ? startLeft + Math.max(delta, -Math.max(0, startLeft - leftMin))
        : startLeft + delta;
      const aboveShrink = latestLeft - (startLeft + delta);
      latestAbove = above && aboveShrink > 0 ? above.start - aboveShrink : undefined;
      // Past the right child's minimum the cascade absorber gives up the rest.
      latestRight =
        cascade > 0
          ? startRight - Math.min(delta, Math.max(0, startRight - rightMin))
          : startRight - delta;
      // Skip the override on noPin children so they stay content-sized; also
      // skip on a sole absorber adjacent to a noPin sibling, since pinning the
      // absorber temporarily would steal the space the noPin child can't take.
      // Freeze every absorber: leaving only a fractional grow weight (e.g.
      // notes at 0.25) in flex layout would consume only part of the free space.
      const override: Record<string, number> = soleAbs ? {} : { ...absorberSizes };
      if (!soleAbs && reroutedAbsorberId) {
        override[reroutedAbsorberId] = absorberStart + (leftContentSized ? delta : -delta);
      }
      if (!leftContentSized && !(leftIsAbs && rightContentSized && soleAbs)) {
        override[leftChild.id] = latestLeft;
      }
      if (!rightContentSized && !(rightIsAbs && leftContentSized && soleAbs)) {
        override[rightChild.id] = latestRight;
      }
      if (above && latestAbove !== undefined) override[above.child.id] = latestAbove;
      setDragOverride(override);
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', cancel);
      cancelDrag = undefined;
      setDraggingIdx(null);
      queueMicrotask(refreshMeasures);
    };
    const cancel = () => {
      cleanup();
      setDragOverride({});
    };
    const onUp = () => {
      cleanup();
      if (latestLeft === startLeft && latestRight === startRight) {
        setDragOverride({});
        return;
      }
      const leftKey = leftContentSized || leftIsAbs ? null : keyFor(leftChild.id);
      const rightKey = rightContentSized || rightIsAbs ? null : keyFor(rightChild.id);
      // Capture all absorber sizes before changing any styles. Saving only
      // adjacent absorbers loses the split or mixes old weights with pixels.
      const absorberPins = soleAbs
        ? []
        : props.children
            .filter((child) => isAbsorber(child.id) && !isContentSized(child))
            .map((child) => ({ key: keyFor(child.id), size: measureWrapper(child.id) }));
      batch(() => {
        if (leftKey) setPanelUserSize(leftKey, latestLeft);
        if (rightKey) setPanelUserSize(rightKey, latestRight);
        const aboveKey = above ? keyFor(above.child.id) : null;
        if (aboveKey && latestAbove !== undefined) setPanelUserSize(aboveKey, latestAbove);
        for (const { key, size } of absorberPins) {
          if (key && size > 0) setPanelUserSize(key, size);
        }
        // Clear the drag override in the same batch so there's no frame where
        // both the override and the fresh userSize are absent.
        setDragOverride({});
      });
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', cancel);
    cancelDrag = cancel;
  }

  function unpin(handleIdx: number) {
    const left = props.children[handleIdx];
    const right = props.children[handleIdx + 1];
    if (!left || !right || !props.persistKey) return;
    deletePanelUserSize([`${props.persistKey}:${left.id}`, `${props.persistKey}:${right.id}`]);
  }

  /** The fixed-size side a keyboard can resize: one pinnable child beside the sole
   *  absorber. Other layouts stay drag-only rather than guess how to share space. */
  function keyboardTarget(handleIdx: number) {
    const left = props.children[handleIdx];
    const right = props.children[handleIdx + 1];
    if (!left || !right || !props.persistKey || absorberSet().size !== 1) return null;
    if (isContentSized(left) || isContentSized(right)) return null;
    if (isAbsorber(left.id) === isAbsorber(right.id)) return null;
    const fixedIsLeft = !isAbsorber(left.id);
    return fixedIsLeft
      ? { fixed: left, absorber: right, sign: 1 }
      : { fixed: right, absorber: left, sign: -1 };
  }

  /** Measured size and limits of the keyboard-controlled pane, or null when
   *  nothing meaningful can be measured (the handle then isn't focusable).
   *  `max` never drops below `current`: an absorber already under its minimum
   *  must not make a grow key shrink the pane. */
  function keyboardRange(handleIdx: number) {
    measureTick();
    const target = keyboardTarget(handleIdx);
    if (!target) return null;
    const current = measureWrapper(target.fixed.id);
    if (!(current > 0)) return null;
    const room = measureWrapper(target.absorber.id) - (target.absorber.minSize ?? 0);
    return { target, current, min: target.fixed.minSize ?? 0, max: current + Math.max(0, room) };
  }

  function keyboardSize(key: string, range: { current: number; min: number; max: number }) {
    if (key === 'Home') return range.min;
    if (key === 'End') return range.max;
    return undefined;
  }

  function nudge(handleIdx: number, e: KeyboardEvent) {
    const range = keyboardRange(handleIdx);
    if (!range) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      unpin(handleIdx);
      queueMicrotask(refreshMeasures);
      return;
    }
    const toward = isHorizontal() ? 'ArrowRight' : 'ArrowDown';
    const away = isHorizontal() ? 'ArrowLeft' : 'ArrowUp';
    const { fixed, sign } = range.target;
    let wanted = keyboardSize(e.key, range);
    if (e.key === toward || e.key === away) {
      wanted = range.current + (e.key === toward ? sign : -sign) * KEYBOARD_STEP;
    }
    if (wanted === undefined) return;
    e.preventDefault();
    const size = Math.min(range.max, Math.max(range.min, wanted));
    const key = keyFor(fixed.id);
    if (key && size > 0) setPanelUserSize(key, Math.round(size));
    queueMicrotask(refreshMeasures);
  }

  /** Hide handles where the drag can't produce a visible change: when one
   *  side is noPin and the SOLE absorber is a separate child on the other
   *  side, neither side can grow or shrink, so a visible handle would be a
   *  no-op trap for the user. If the noPin side is itself the absorber, the
   *  other side's override still drives a visible drag (the absorber shrinks
   *  via flex:1 1 0), so the handle stays. The same trap sits beyond a noPin
   *  side when the sole absorber lies on the far side of the handle: the
   *  drag then trades space between panes the grip is not between, while the
   *  grip itself cannot follow the pointer (a noPin left pins everything
   *  above the handle, a noPin right everything below), so it hides too.
   *  A sole absorber id that names no child (a caller's "nothing can absorb"
   *  sentinel) leaves no pane able to flex, so a handle beside a noPin side
   *  is that same trap wherever it sits. */
  function isHandleInert(handleIdx: number): boolean {
    const left = props.children[handleIdx];
    const right = props.children[handleIdx + 1];
    if (!left || !right) return false;
    const leftContentSized = isContentSized(left);
    const rightContentSized = isContentSized(right);
    if (leftContentSized && rightContentSized) return true;
    const sole = absorberSet().size === 1;
    if (sole && leftContentSized && !isAbsorber(left.id) && isAbsorber(right.id)) return true;
    if (sole && rightContentSized && !isAbsorber(right.id) && isAbsorber(left.id)) return true;
    const absorberIdx = props.children.findIndex((c) => isAbsorber(c.id));
    if (sole && leftContentSized && (absorberIdx < 0 || absorberIdx > handleIdx)) return true;
    if (sole && rightContentSized && (absorberIdx < 0 || absorberIdx < handleIdx)) return true;
    return false;
  }

  return (
    <div
      ref={rootEl}
      class={props.class}
      style={{
        display: 'flex',
        'flex-direction': isHorizontal() ? 'row' : 'column',
        width: '100%',
        height: '100%',
        // Keep both panes reachable when even their minimum widths cannot fit.
        overflow: isHorizontal() ? 'auto' : 'hidden',
        ...props.style,
      }}
    >
      <For each={props.children}>
        {(child, i) => {
          // Measuring reads the layout; share one read among this handle's aria attributes.
          const range = createMemo(() => keyboardRange(i()));
          return (
            <>
              <div
                class="rp-cell"
                ref={(el) => {
                  wrapperRefs.set(child.id, el);
                  onCleanup(() => wrapperRefs.delete(child.id));
                }}
                style={childStyle(child)}
              >
                {child.content()}
              </div>
              {i() < props.children.length - 1 && !isHandleInert(i()) && (
                <div
                  class={`resize-handle resize-handle-${isHorizontal() ? 'h' : 'v'} ${draggingIdx() === i() ? 'dragging' : ''}`}
                  role="separator"
                  aria-orientation={isHorizontal() ? 'vertical' : 'horizontal'}
                  aria-label={range()?.target.fixed.resizeLabel}
                  aria-valuenow={roundOrUndefined(range()?.current)}
                  aria-valuemin={roundOrUndefined(range()?.min)}
                  aria-valuemax={roundOrUndefined(range()?.max)}
                  tabIndex={range() ? 0 : undefined}
                  onFocus={refreshMeasures}
                  onKeyDown={(e) => nudge(i(), e)}
                  onMouseDown={(e) => beginDrag(i(), e)}
                  onDblClick={() => unpin(i())}
                />
              )}
            </>
          );
        }}
      </For>
    </div>
  );
}
