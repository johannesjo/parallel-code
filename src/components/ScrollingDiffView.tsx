import { For, Show, createSignal, createEffect, onMount, onCleanup, untrack, on } from 'solid-js';
import type { JSX } from 'solid-js';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { getStatusColor } from '../lib/status-colors';
import { openFileInEditor } from '../lib/shell';
import { highlightLines, detectLang } from '../lib/shiki-highlighter';
import { highlightSearchInHtml } from '../lib/diff-search-highlight';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import type { FileDiff, Hunk, DiffLine } from '../lib/unified-diff-parser';
import { debug as logDebug, warn as logWarn } from '../lib/log';
import type { FileDiffResult } from '../ipc/types';
import { getDiffSelection } from '../lib/diff-selection';
import { prefersMotion } from '../lib/reducedMotion';
import { getContextGapLineCount, type ContextGapRange } from '../lib/diff-context-gaps';
import { countFileSearchMatches, getInitialCollapsedFiles } from '../lib/diff-collapse';
import { isImagePath } from '../../electron/shared/image-file';
import { AskCodeCard } from './AskCodeCard';
import { DiffImagePreview } from './DiffImagePreview';
import { createImageViewer } from './ImageViewer';
import { ExternalLinkIcon } from './icons';
import { ReviewCommentCard } from './ReviewCommentCard';
import { QualityFindingCard } from './QualityFindingCard';
import { InlineInput } from './InlineInput';
import { useReview, type ActiveQuestion, type ReviewScrollTarget } from './ReviewProvider';
import type { QualityFinding } from '../lib/quality-findings';
import type { ReviewAnnotation, DiffInteractionMode } from './review-types';
import {
  expandCollapsedFileForNavigation,
  scheduleReviewNavigationHighlightClear,
} from './review-navigation';

interface ScrollingDiffViewProps {
  files: FileDiff[];
  scrollToPath: string | null;
  worktreePath: string;
  /** Captured tours must not fetch context from the live worktree. */
  allowContextExpansion?: boolean;
  /** Why unchanged lines cannot be expanded, shown on each gap; "not captured" by default. */
  contextNote?: string;
  /** Base branch for diff comparison (e.g. 'main', 'develop'). Undefined = auto-detect. */
  baseBranch?: string;
  searchQuery?: string;
  scrollToAnnotation?: ReviewScrollTarget | null;
  onScrollRef?: (el: HTMLDivElement) => void;
}

const STATUS_LABELS: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
};

const LINE_BG: Record<DiffLine['type'], string> = {
  add: theme.diffAddBg,
  remove: theme.diffRemoveBg,
  context: 'transparent',
};

/** Gaps with this many lines or fewer are auto-expanded instead of collapsed. */
const MIN_COLLAPSE_LINES = 5;

const INDICATOR: Record<DiffLine['type'], string> = {
  add: '+',
  remove: '-',
  context: ' ',
};

function indicatorColor(type: DiffLine['type']): string {
  if (type === 'add') return theme.success;
  if (type === 'remove') return theme.error;
  return theme.fgSubtle;
}

/** Filter items that belong to a specific hunk by checking a line number key. */
function itemsForHunk<T>(
  items: T[],
  filePath: string,
  getPath: (item: T) => string,
  getLine: (item: T) => number,
  hunkStart: number,
  nextHunkStart: number,
): T[] {
  return items.filter(
    (item) =>
      getPath(item) === filePath && getLine(item) >= hunkStart && getLine(item) < nextHunkStart,
  );
}

interface HighlightRange {
  filePath: string;
  startLine: number;
  endLine: number;
  side?: 'old' | 'new';
}

function isLineHighlighted(
  range: HighlightRange | null | undefined,
  filePath: string,
  line: DiffLine,
): boolean {
  const lineNumber = range?.side === 'old' ? line.oldLine : line.newLine;
  return (
    !!range &&
    range.filePath === filePath &&
    lineNumber !== null &&
    lineNumber >= range.startLine &&
    lineNumber <= range.endLine
  );
}

// ---------------------------------------------------------------------------
// Search highlight helpers
// ---------------------------------------------------------------------------

const SEARCH_HIGHLIGHT_BG = `color-mix(in srgb, ${theme.searchMatch} 35%, transparent)`;
const CURRENT_MATCH_BG = `color-mix(in srgb, ${theme.searchMatchActive} 35%, transparent)`;

function highlightSearchMatches(text: string, query: string | undefined): JSX.Element {
  if (!query || query.length === 0) return <>{text}</>;
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const parts: JSX.Element[] = [];
  let lastIdx = 0;
  let idx = lowerText.indexOf(lowerQuery);
  while (idx !== -1) {
    if (idx > lastIdx) parts.push(<>{text.slice(lastIdx, idx)}</>);
    parts.push(
      <mark style={{ background: SEARCH_HIGHLIGHT_BG, color: 'inherit', 'border-radius': '2px' }}>
        {text.slice(idx, idx + query.length)}
      </mark>,
    );
    lastIdx = idx + query.length;
    idx = lowerText.indexOf(lowerQuery, lastIdx);
  }
  if (lastIdx < text.length) parts.push(<>{text.slice(lastIdx)}</>);
  return <>{parts}</>;
}

const SEARCH_MARK_OPEN = `<mark style="background:${SEARCH_HIGHLIGHT_BG};color:inherit;border-radius:2px">`;

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function DiffLineView(props: {
  line: DiffLine;
  highlightedHtml: string | null;
  searchQuery?: string;
  filePath: string;
  highlighted?: boolean;
}) {
  const bg = () => (props.highlighted ? CURRENT_MATCH_BG : LINE_BG[props.line.type]);

  return (
    <div
      data-file-path={props.filePath}
      data-new-line={props.line.newLine ?? undefined}
      data-old-line={props.line.oldLine ?? undefined}
      data-line-type={props.line.type}
      style={{
        display: 'grid',
        'grid-template-columns': '40px 40px 1rem 1fr',
        background: bg(),
        'font-family': "'JetBrains Mono', monospace",
        'font-size': sf(13),
        'line-height': '1.5',
      }}
    >
      {/* Old line number */}
      <span
        style={{
          'text-align': 'right',
          color: theme.fgSubtle,
          'font-size': sf(12),
          'user-select': 'none',
          padding: '0 4px',
        }}
      >
        {props.line.oldLine ?? ''}
      </span>

      {/* New line number */}
      <span
        style={{
          'text-align': 'right',
          color: theme.fgSubtle,
          'font-size': sf(12),
          'user-select': 'none',
          padding: '0 4px',
        }}
      >
        {props.line.newLine ?? ''}
      </span>

      {/* Indicator (+/-/space) */}
      <span
        style={{
          'text-align': 'center',
          color: indicatorColor(props.line.type),
          'font-weight': '600',
          'user-select': 'none',
        }}
      >
        {INDICATOR[props.line.type]}
      </span>

      {/* Code content */}
      {props.highlightedHtml ? (
        <span
          style={{
            'white-space': 'pre-wrap',
            'overflow-wrap': 'break-word',
            'padding-right': '8px',
          }}
          // eslint-disable-next-line solid/no-innerhtml -- HTML from our own Shiki highlighter, safe
          innerHTML={highlightSearchInHtml(
            props.highlightedHtml,
            props.searchQuery,
            SEARCH_MARK_OPEN,
          )}
        />
      ) : (
        <span
          style={{
            'white-space': 'pre-wrap',
            'overflow-wrap': 'break-word',
            'padding-right': '8px',
          }}
        >
          {highlightSearchMatches(props.line.content, props.searchQuery)}
        </span>
      )}
    </div>
  );
}

function HunkView(props: {
  hunk: Hunk;
  lang: string;
  searchQuery?: string;
  filePath: string;
  highlightedRange?: HighlightRange | null;
  pendingInputAfterLine?: number | null;
  onSubmit?: (text: string, mode: 'review' | 'ask') => void;
  onDismiss?: () => void;
}) {
  const [highlighted, setHighlighted] = createSignal<string[] | null>(null);

  onMount(() => {
    const code = props.hunk.lines.map((l) => l.content).join('\n');
    highlightLines(code, props.lang)
      .then((result) => setHighlighted(result))
      .catch((err: unknown) => {
        // Non-fatal — fallback to plain text. Debug-level so it never
        // dominates verbose logs (highlighting is best-effort).
        logDebug('diff.highlight', 'highlightLines failed', { err });
      });
  });

  return (
    <For each={props.hunk.lines}>
      {(line, i) => (
        <>
          <DiffLineView
            line={line}
            highlightedHtml={highlighted()?.[i()] ?? null}
            searchQuery={props.searchQuery}
            filePath={props.filePath}
            highlighted={isLineHighlighted(props.highlightedRange, props.filePath, line)}
          />
          <Show
            when={
              props.pendingInputAfterLine !== null && line.newLine === props.pendingInputAfterLine
            }
          >
            <InlineInput
              onSubmit={(text, mode) => props.onSubmit?.(text, mode)}
              onDismiss={() => props.onDismiss?.()}
            />
          </Show>
        </>
      )}
    </For>
  );
}

async function loadContextLines(args: {
  worktreePath: string;
  filePath: string;
  baseBranch?: string;
  range: ContextGapRange;
}): Promise<DiffLine[]> {
  const result = await invoke<FileDiffResult>(IPC.GetFileDiff, {
    worktreePath: args.worktreePath,
    filePath: args.filePath,
    baseBranch: args.baseBranch,
  });
  const fileLines = result.newContent.split('\n');
  const totalLines = result.newContent.endsWith('\n') ? fileLines.length - 1 : fileLines.length;
  const endLine = args.range.endLine ?? totalLines + 1;
  const gapLines: DiffLine[] = [];
  for (let n = args.range.startLine; n < endLine; n++) {
    gapLines.push({
      type: 'context',
      content: fileLines[n - 1] ?? '',
      oldLine: args.range.oldLineStart + (n - args.range.startLine),
      newLine: n,
    });
  }
  return gapLines;
}

/** Focuses a line until the focus moves on; lines are no tab stops of their own. */
function focusLine(line: HTMLElement | null | undefined) {
  if (!line) return;
  line.tabIndex = -1;
  line.addEventListener('blur', () => line.removeAttribute('tabindex'), { once: true });
  line.focus({ preventScroll: true });
}

function ContextGapView(props: {
  allowContextExpansion?: boolean;
  contextNote?: string;
  range: ContextGapRange;
  lang: string;
  worktreePath: string;
  filePath: string;
  baseBranch?: string;
  searchQuery?: string;
  highlightedRange?: HighlightRange | null;
  borderTop?: boolean;
  borderBottom?: boolean;
}) {
  const [expanded, setExpanded] = createSignal(false);
  const [lines, setLines] = createSignal<DiffLine[]>([]);
  const [highlighted, setHighlighted] = createSignal<string[] | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [hiddenCount, setHiddenCount] = createSignal<number | null>(
    untrack(() => getContextGapLineCount(props.range)),
  );
  let cachedGapLines: DiffLine[] | null = null;
  let button: HTMLButtonElement | undefined;

  createEffect(() => {
    if (!expanded()) {
      setHiddenCount(getContextGapLineCount(props.range));
    }
  });

  function showLines(gapLines: DiffLine[]) {
    // The lines take the place of a focused button, so the focus moves on to the first one.
    const section = document.activeElement === button ? button?.parentElement : null;
    setLines(gapLines);
    setHiddenCount(gapLines.length);
    setExpanded(true);
    focusLine(section?.querySelector<HTMLElement>(`[data-new-line="${gapLines[0]?.newLine}"]`));

    const code = gapLines.map((l) => l.content).join('\n');
    highlightLines(code, props.lang)
      .then(setHighlighted)
      .catch((err: unknown) => {
        logDebug('diff.highlight', 'highlightLines failed', { err });
      });
  }

  async function expand() {
    if (props.allowContextExpansion === false || expanded() || loading()) return;
    setLoading(true);
    try {
      const gapLines =
        cachedGapLines ??
        (await loadContextLines({
          worktreePath: props.worktreePath,
          filePath: props.filePath,
          baseBranch: props.baseBranch,
          range: props.range,
        }));
      cachedGapLines = null;
      if (gapLines.length === 0) {
        setHiddenCount(0);
        return;
      }
      showLines(gapLines);
    } catch (err) {
      logWarn('diff.expand', 'failed to expand context lines', { err });
    } finally {
      setLoading(false);
    }
  }

  onMount(async () => {
    if (props.allowContextExpansion === false) return;
    const count = getContextGapLineCount(props.range);
    if (count !== null) {
      if (count > 0 && count <= MIN_COLLAPSE_LINES) await expand();
      return;
    }

    setLoading(true);
    try {
      cachedGapLines = await loadContextLines({
        worktreePath: props.worktreePath,
        filePath: props.filePath,
        baseBranch: props.baseBranch,
        range: props.range,
      });
      setHiddenCount(cachedGapLines.length);
      if (cachedGapLines.length > 0 && cachedGapLines.length <= MIN_COLLAPSE_LINES) {
        showLines(cachedGapLines);
        cachedGapLines = null;
      }
    } catch (err) {
      logWarn('diff.expand', 'failed to inspect trailing context lines', { err });
      setHiddenCount(0);
    } finally {
      setLoading(false);
    }
  });

  const gapStyle = () => ({
    padding: '2px 0',
    'text-align': 'center' as const,
    color: theme.fgSubtle,
    'font-size': sf(12),
    'font-family': "'JetBrains Mono', monospace",
    background: theme.bgElevated,
    'border-style': 'none',
    'border-top': props.borderTop ? `1px solid ${theme.borderSubtle}` : 'none',
    'border-bottom': props.borderBottom ? `1px solid ${theme.borderSubtle}` : 'none',
    'user-select': 'none' as const,
  });

  return (
    <Show when={hiddenCount() !== 0}>
      <Show
        when={expanded()}
        fallback={
          <Show
            when={props.allowContextExpansion !== false}
            fallback={
              <div style={gapStyle()}>
                {hiddenCount() !== null ? `${hiddenCount()} lines` : 'Additional context'}{' '}
                {props.contextNote ?? 'not captured'}
              </div>
            }
          >
            <button
              ref={button}
              type="button"
              class="diff-gap"
              onClick={expand}
              style={{
                ...gapStyle(),
                display: 'block',
                width: '100%',
                'line-height': 'inherit',
                cursor: 'pointer',
              }}
            >
              {loading()
                ? 'Loading…'
                : hiddenCount() !== null
                  ? `Show ${hiddenCount()} hidden lines`
                  : 'Show hidden lines'}
            </button>
          </Show>
        }
      >
        <For each={lines()}>
          {(line, i) => (
            <DiffLineView
              line={line}
              highlightedHtml={highlighted()?.[i()] ?? null}
              searchQuery={props.searchQuery}
              filePath={props.filePath}
              highlighted={isLineHighlighted(props.highlightedRange, props.filePath, line)}
            />
          )}
        </For>
      </Show>
    </Show>
  );
}

function FileSection(props: {
  allowContextExpansion?: boolean;
  contextNote?: string;
  file: FileDiff;
  worktreePath: string;
  baseBranch?: string;
  ref: (el: HTMLDivElement) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  dimmed: boolean;
  searchQuery?: string;
  /** Search hits inside this file — surfaced on the header while it stays collapsed. */
  searchMatchCount: number;
  activeQuestions: ActiveQuestion[];
  onDismissQuestion: (id: string) => void;
  reviewAnnotations: ReviewAnnotation[];
  onDismissAnnotation: (id: string) => void;
  onAnnotationUpdate: (id: string, comment: string) => void;
  qualityFindings: QualityFinding[];
  onDismissFinding: (id: string) => void;
  highlightedRange?: HighlightRange | null;
  pendingInput?: { filePath: string; afterLine: number } | null;
  onSubmit: (text: string, mode: 'review' | 'ask') => void;
  onDismiss: () => void;
  /** Opens a worktree image full screen; absent where the live worktree must not be read. */
  onOpenImage?: (filePath: string) => void;
}) {
  const lang = () => detectLang(props.file.path);
  const isImage = () => props.file.binary && isImagePath(props.file.path);
  const imagePath = () =>
    isImage() && props.file.status !== 'D' && props.worktreePath && props.onOpenImage
      ? `${props.worktreePath}/${props.file.path}`
      : undefined;
  const added = () =>
    props.file.hunks.reduce((s, h) => s + h.lines.filter((l) => l.type === 'add').length, 0);
  const removed = () =>
    props.file.hunks.reduce((s, h) => s + h.lines.filter((l) => l.type === 'remove').length, 0);

  return (
    <div
      ref={props.ref}
      style={{
        margin: '16px 10px',
        border: `1px solid ${theme.border}`,
        'border-radius': 'var(--radius-md)',
        overflow: 'hidden',
        background: theme.bgElevated,
        opacity: props.dimmed ? '0.25' : '1',
        // Dims at once; only the return to full strength fades.
        transition: props.dimmed ? 'none' : 'opacity var(--motion-enter) var(--ease-out)',
      }}
    >
      {/* Sticky file header */}
      <div
        onClick={() => props.onCollapsedChange(!props.collapsed)}
        style={{
          position: 'sticky',
          top: '0',
          'z-index': '1',
          display: 'flex',
          'align-items': 'center',
          gap: '8px',
          padding: '3px 10px',
          background: `color-mix(in srgb, ${theme.bgElevated} 96%, white)`,
          'border-bottom': `1px solid ${theme.border}`,
          cursor: 'pointer',
          'user-select': 'none',
        }}
      >
        {/* Collapse toggle. The header's click handler does the toggling; the
            button makes it reachable by keyboard, where Enter and Space click it. */}
        <button
          type="button"
          aria-expanded={!props.collapsed}
          aria-label={props.file.path}
          style={{
            background: 'transparent',
            border: 'none',
            padding: '0',
            font: 'inherit',
            color: theme.fgSubtle,
            'font-size': sf(12),
            cursor: 'pointer',
            transition: 'transform var(--motion-fast) var(--ease-out)',
            transform: props.collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
            display: 'inline-block',
          }}
        >
          ▾
        </button>

        {/* Status badge */}
        <span
          style={{
            'font-size': sf(12),
            'font-weight': '600',
            padding: '2px 8px',
            'border-radius': 'var(--radius-xs)',
            color: getStatusColor(props.file.status),
            background:
              props.file.status === 'M'
                ? 'color-mix(in srgb, var(--fg) 6%, transparent)'
                : `color-mix(in srgb, ${getStatusColor(props.file.status)} 15%, transparent)`,
          }}
        >
          {STATUS_LABELS[props.file.status] ?? props.file.status}
        </span>

        {/* File path */}
        <span
          style={{
            flex: '1',
            'font-size': sf(13),
            'font-family': "'JetBrains Mono', monospace",
            color: theme.fg,
            overflow: 'hidden',
            'text-overflow': 'ellipsis',
            'white-space': 'nowrap',
          }}
        >
          {props.file.path}
        </span>

        {/* Collapsed files hide their own <mark>s, so surface the hit count here. */}
        <Show when={props.collapsed && props.searchMatchCount > 0}>
          <span
            style={{
              'font-size': sf(12),
              'font-weight': '600',
              padding: '2px 8px',
              'border-radius': 'var(--radius-xs)',
              color: theme.fg,
              background: SEARCH_HIGHLIGHT_BG,
              'white-space': 'nowrap',
            }}
          >
            {props.searchMatchCount} {props.searchMatchCount === 1 ? 'match' : 'matches'}
          </span>
        </Show>

        <span
          style={{
            'font-size': sf(12),
            color: theme.success,
            'font-family': "'JetBrains Mono', monospace",
          }}
        >
          +{added()}
        </span>
        <span
          style={{
            'font-size': sf(12),
            color: theme.error,
            'font-family': "'JetBrains Mono', monospace",
          }}
        >
          -{removed()}
        </span>

        {/* Open in editor button */}
        <button
          class="icon-btn"
          onClick={(e) => {
            e.stopPropagation();
            openFileInEditor(props.worktreePath, props.file.path);
          }}
          disabled={!props.worktreePath}
          style={{
            background: 'transparent',
            border: 'none',
            color: theme.fgMuted,
            cursor: props.worktreePath ? 'pointer' : 'default',
            opacity: props.worktreePath ? '1' : '0.3',
            padding: '4px',
            display: 'flex',
            'align-items': 'center',
            'border-radius': 'var(--radius-xs)',
          }}
          title="Open in editor"
        >
          <ExternalLinkIcon />
        </button>
      </div>

      {/* File body */}
      <Show when={!props.collapsed}>
        <Show when={imagePath()}>
          {(path) => <DiffImagePreview filePath={path()} onOpen={(p) => props.onOpenImage?.(p)} />}
        </Show>
        <Show when={props.file.binary && !imagePath()}>
          <div
            style={{
              padding: '24px',
              'text-align': 'center',
              color: theme.fgMuted,
              'font-size': sf(13),
            }}
          >
            {isImage() && props.file.status === 'D'
              ? 'Image deleted'
              : 'Binary file — cannot display diff'}
          </div>
        </Show>

        <Show when={!props.file.binary}>
          <div
            style={{
              'padding-bottom': '8px',
              background: 'color-mix(in srgb, var(--fg) 6%, transparent)',
            }}
          >
            <Show when={props.file.hunks.length > 0 && props.file.status === 'M'}>
              <ContextGapView
                allowContextExpansion={props.allowContextExpansion}
                contextNote={props.contextNote}
                range={{
                  startLine: 1,
                  endLine: props.file.hunks[0].newStart,
                  oldLineStart: 1,
                }}
                lang={lang()}
                worktreePath={props.worktreePath}
                filePath={props.file.path}
                baseBranch={props.baseBranch}
                searchQuery={props.searchQuery}
                highlightedRange={props.highlightedRange}
                borderBottom
              />
            </Show>
            <For each={props.file.hunks}>
              {(hunk, hunkIdx) => (
                <>
                  <Show when={hunkIdx() > 0 && props.file.status === 'M'}>
                    <ContextGapView
                      allowContextExpansion={props.allowContextExpansion}
                      contextNote={props.contextNote}
                      range={{
                        startLine:
                          props.file.hunks[hunkIdx() - 1].newStart +
                          props.file.hunks[hunkIdx() - 1].newCount,
                        endLine: hunk.newStart,
                        oldLineStart:
                          props.file.hunks[hunkIdx() - 1].oldStart +
                          props.file.hunks[hunkIdx() - 1].oldCount,
                      }}
                      lang={lang()}
                      worktreePath={props.worktreePath}
                      filePath={props.file.path}
                      baseBranch={props.baseBranch}
                      searchQuery={props.searchQuery}
                      highlightedRange={props.highlightedRange}
                      borderTop
                      borderBottom
                    />
                  </Show>
                  <HunkView
                    hunk={hunk}
                    lang={lang()}
                    searchQuery={props.searchQuery}
                    filePath={props.file.path}
                    highlightedRange={props.highlightedRange}
                    pendingInputAfterLine={
                      props.pendingInput?.filePath === props.file.path
                        ? props.pendingInput.afterLine
                        : null
                    }
                    onSubmit={props.onSubmit}
                    onDismiss={props.onDismiss}
                  />
                  {(() => {
                    const nextStart = props.file.hunks[hunkIdx() + 1]?.newStart ?? Infinity;
                    return (
                      <>
                        <For
                          each={itemsForHunk(
                            props.activeQuestions,
                            props.file.path,
                            (q) => q.source,
                            (q) => q.afterLine,
                            hunk.newStart,
                            nextStart,
                          )}
                        >
                          {(q) => (
                            <AskCodeCard
                              requestId={q.id}
                              question={q.question}
                              filePath={q.source}
                              startLine={q.startLine}
                              endLine={q.endLine}
                              selectedText={q.selectedText}
                              worktreePath={props.worktreePath}
                              onDismiss={() => props.onDismissQuestion(q.id)}
                            />
                          )}
                        </For>
                        <For
                          each={itemsForHunk(
                            props.reviewAnnotations,
                            props.file.path,
                            (a) => a.filePath,
                            (a) => a.endLine,
                            hunk.newStart,
                            nextStart,
                          )}
                        >
                          {(a) => (
                            <ReviewCommentCard
                              annotation={a}
                              onDismiss={() => props.onDismissAnnotation(a.id)}
                              onUpdate={(comment) => props.onAnnotationUpdate(a.id, comment)}
                            />
                          )}
                        </For>
                        <For
                          each={itemsForHunk(
                            props.qualityFindings,
                            props.file.path,
                            (finding) => finding.location.filePath,
                            (finding) => finding.location.startLine,
                            hunk.newStart,
                            nextStart,
                          )}
                        >
                          {(finding) => (
                            <QualityFindingCard
                              finding={finding}
                              onDismiss={() => props.onDismissFinding(finding.id)}
                            />
                          )}
                        </For>
                      </>
                    );
                  })()}
                </>
              )}
            </For>
            <Show when={props.file.hunks.length > 0 && props.file.status === 'M'}>
              <ContextGapView
                allowContextExpansion={props.allowContextExpansion}
                contextNote={props.contextNote}
                range={{
                  startLine:
                    props.file.hunks[props.file.hunks.length - 1].newStart +
                    props.file.hunks[props.file.hunks.length - 1].newCount,
                  oldLineStart:
                    props.file.hunks[props.file.hunks.length - 1].oldStart +
                    props.file.hunks[props.file.hunks.length - 1].oldCount,
                }}
                lang={lang()}
                worktreePath={props.worktreePath}
                filePath={props.file.path}
                baseBranch={props.baseBranch}
                searchQuery={props.searchQuery}
                highlightedRange={props.highlightedRange}
                borderTop
              />
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function ScrollingDiffView(props: ScrollingDiffViewProps) {
  const review = useReview();
  const imageViewer = createImageViewer();
  function openImage(filePath: string) {
    // Arrows in the viewer step through the diff's other changed images.
    const images = props.files
      .filter((f) => f.binary && f.status !== 'D' && isImagePath(f.path))
      .map((f) => `${props.worktreePath}/${f.path}`);
    imageViewer.show(filePath, undefined, images);
  }
  const sectionRefs = new Map<string, HTMLDivElement>();
  // Seeded eagerly rather than from the effect below: effects run *after* the
  // first render, so a lazily-collapsed diff would build every file's rows and
  // immediately tear them down again.
  const initialCollapsed = untrack(() => getInitialCollapsedFiles(props.files, props.scrollToPath));
  const [collapsedFiles, setCollapsedFiles] = createSignal<ReadonlySet<string>>(initialCollapsed);
  const [autoCollapsed, setAutoCollapsed] = createSignal(initialCollapsed.size > 0);
  const [dimOthers, setDimOthers] = createSignal(false);
  let navigationFrame: number | undefined;
  let navigationLineFrame: number | undefined;
  let navigationHighlightTimer: ReturnType<typeof setTimeout> | undefined;
  let containerRef: HTMLDivElement | undefined;

  // Re-seed if the file list is ever swapped in place. `defer` skips the first
  // run, which the eager seed above already covered. `on` untracks the callback,
  // so reading scrollToPath here does not subscribe.
  createEffect(
    on(
      () => props.files,
      (files) => {
        const initial = getInitialCollapsedFiles(files, props.scrollToPath);
        setCollapsedFiles(initial);
        setAutoCollapsed(initial.size > 0);
      },
      { defer: true },
    ),
  );

  function expandFile(filePath: string) {
    const current = untrack(collapsedFiles);
    const expanded = expandCollapsedFileForNavigation(current, filePath);
    if (expanded !== current) setCollapsedFiles(expanded);
  }

  function expandAll() {
    setCollapsedFiles(new Set<string>());
    setAutoCollapsed(false);
  }

  const highlightedRange = (): HighlightRange | null => {
    const selection = review.pendingSelection();
    if (selection) {
      return {
        filePath: selection.source,
        startLine: selection.startLine,
        endLine: selection.endLine,
      };
    }
    const target = props.scrollToAnnotation;
    return target
      ? {
          filePath: target.filePath,
          startLine: target.startLine,
          endLine: target.endLine ?? target.startLine,
          side: target.side,
        }
      : null;
  };

  function clearNavigationSchedule() {
    if (navigationFrame !== undefined) cancelAnimationFrame(navigationFrame);
    if (navigationLineFrame !== undefined) cancelAnimationFrame(navigationLineFrame);
    clearTimeout(navigationHighlightTimer);
    navigationFrame = undefined;
    navigationLineFrame = undefined;
    navigationHighlightTimer = undefined;
  }

  onCleanup(clearNavigationSchedule);

  /** Scroll to a file section when scrollToPath changes. */
  createEffect(() => {
    const target = props.scrollToPath;
    if (!target) return;
    expandFile(target);
    if (prefersMotion()) {
      setDimOthers(true);
      // Undim a frame after the dimmed state is painted, or there is nothing to fade from.
      let undimFrame = requestAnimationFrame(() => {
        undimFrame = requestAnimationFrame(() => setDimOthers(false));
      });
      onCleanup(() => {
        cancelAnimationFrame(undimFrame);
        setDimOthers(false);
      });
    }
    // Wait for DOM to settle before scrolling
    requestAnimationFrame(() => {
      const el = sectionRefs.get(target);
      if (el && containerRef) {
        const containerTop = containerRef.getBoundingClientRect().top;
        const elTop = el.getBoundingClientRect().top;
        const scrollPos = elTop - containerTop + containerRef.scrollTop - 50;
        containerRef.scrollTop = Math.max(0, scrollPos);
      }
    });
  });

  /** Scroll to first search match when query changes. */
  createEffect(() => {
    const q = props.searchQuery;
    if (!q) return;
    requestAnimationFrame(() => {
      const mark = containerRef?.querySelector('mark');
      if (mark && containerRef) {
        const containerTop = containerRef.getBoundingClientRect().top;
        const markTop = mark.getBoundingClientRect().top;
        const scrollPos = markTop - containerTop + containerRef.scrollTop - 80;
        containerRef.scrollTop = Math.max(0, scrollPos);
      }
    });
  });

  /** Scroll to a specific annotation (e.g. clicked in the sidebar). */
  createEffect(() => {
    const target = props.scrollToAnnotation;
    clearNavigationSchedule();
    if (!target) return;
    expandFile(target.filePath);

    navigationFrame = requestAnimationFrame(() => {
      navigationFrame = undefined;
      navigationLineFrame = requestAnimationFrame(() => {
        navigationLineFrame = undefined;
        const el = containerRef?.querySelector(
          `[data-file-path="${CSS.escape(target.filePath)}"][data-${target.side === 'old' ? 'old' : 'new'}-line="${target.startLine}"]`,
        );
        if (el && containerRef) {
          const containerTop = containerRef.getBoundingClientRect().top;
          const elTop = el.getBoundingClientRect().top;
          containerRef.scrollTop = elTop - containerTop + containerRef.scrollTop - 80;
        }
        navigationHighlightTimer = scheduleReviewNavigationHighlightClear(
          target,
          () => untrack(() => props.scrollToAnnotation),
          () => review.setScrollTarget(null),
        );
      });
    });
  });

  onMount(() => {
    function onMouseDown(e: MouseEvent) {
      // For double-clicks (detail >= 2) outside a diff line, prevent the
      // browser from creating its "snap to nearest text" selection at all,
      // so the user doesn't see a brief blue flash on the last diff line.
      // Note: this fires on the second mousedown of the sequence — the
      // first mousedown of a double-click has detail === 1.
      if (e.button !== 0 || e.detail < 2) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      )
        return;
      if (!target.closest('[data-line-type]')) e.preventDefault();
    }

    function onMouseUp() {
      requestAnimationFrame(() => {
        const sel = getDiffSelection();
        if (!sel) {
          return;
        }

        review.handleSelection({
          source: sel.filePath,
          startLine: sel.startLine,
          endLine: sel.endLine,
          selectedText: sel.selectedText,
        });
      });
    }

    containerRef?.addEventListener('mousedown', onMouseDown);
    containerRef?.addEventListener('mouseup', onMouseUp);
    onCleanup(() => {
      containerRef?.removeEventListener('mousedown', onMouseDown);
      containerRef?.removeEventListener('mouseup', onMouseUp);
    });
  });

  function handleSubmit(text: string, mode: DiffInteractionMode) {
    const savedScroll = containerRef?.scrollTop ?? 0;

    review.handleSubmit(text, mode);

    requestAnimationFrame(() => {
      if (containerRef) containerRef.scrollTop = savedScroll;
    });
  }

  function dismissInput() {
    review.clearPendingSelection();
  }

  return (
    <div
      ref={(el) => {
        containerRef = el;
        props.onScrollRef?.(el);
      }}
      style={{
        height: '100%',
        'overflow-y': 'auto',
        background: theme.bg,
        position: 'relative',
      }}
    >
      <Show when={autoCollapsed() && collapsedFiles().size > 0}>
        <div
          style={{
            display: 'flex',
            'align-items': 'center',
            gap: '10px',
            margin: '10px 10px 0',
            padding: '8px 12px',
            border: `1px solid ${theme.border}`,
            'border-radius': 'var(--radius-md)',
            background: theme.bgElevated,
            'font-size': sf(12),
            color: theme.fgMuted,
            'user-select': 'none',
          }}
        >
          <span style={{ flex: '1' }}>
            Large diff — files start collapsed to keep this view responsive. Click a file to expand
            it.
          </span>
          <button
            class="btn-secondary"
            onClick={expandAll}
            style={{
              background: 'transparent',
              border: `1px solid ${theme.border}`,
              'border-radius': 'var(--radius-xs)',
              color: theme.fg,
              cursor: 'pointer',
              'font-size': sf(12),
              padding: '3px 10px',
              'white-space': 'nowrap',
            }}
          >
            Expand all {props.files.length} files
          </button>
        </div>
      </Show>

      <For each={props.files}>
        {(file) => (
          <FileSection
            allowContextExpansion={props.allowContextExpansion}
            contextNote={props.contextNote}
            file={file}
            worktreePath={props.worktreePath}
            baseBranch={props.baseBranch}
            ref={(el) => {
              sectionRefs.set(file.path, el);
              onCleanup(() => {
                if (sectionRefs.get(file.path) === el) sectionRefs.delete(file.path);
              });
            }}
            collapsed={collapsedFiles().has(file.path)}
            onCollapsedChange={(collapsed) =>
              setCollapsedFiles((previous) => {
                const next = new Set(previous);
                if (collapsed) next.add(file.path);
                else next.delete(file.path);
                return next;
              })
            }
            dimmed={dimOthers() && file.path !== props.scrollToPath}
            searchQuery={props.searchQuery}
            searchMatchCount={countFileSearchMatches(file, props.searchQuery)}
            activeQuestions={review.activeQuestions()}
            onDismissQuestion={review.dismissQuestion}
            reviewAnnotations={review.annotations()}
            onDismissAnnotation={review.dismissAnnotation}
            onAnnotationUpdate={review.updateAnnotation}
            qualityFindings={review
              .openFindings()
              .filter((finding) => finding.freshness === 'current')}
            onDismissFinding={review.dismissFinding}
            highlightedRange={highlightedRange()}
            pendingInput={(() => {
              const pi = review.pendingSelection();
              return pi && pi.source === file.path
                ? { filePath: file.path, afterLine: pi.endLine }
                : null;
            })()}
            onSubmit={handleSubmit}
            onDismiss={dismissInput}
            // Captured diffs must not show what the live worktree holds now.
            onOpenImage={props.allowContextExpansion === false ? undefined : openImage}
          />
        )}
      </For>
      {imageViewer.view()}

      <Show when={props.files.length === 0}>
        <div
          style={{
            padding: '40px',
            'text-align': 'center',
            color: theme.fgMuted,
            'font-size': sf(13),
          }}
        >
          No changes to display
        </div>
      </Show>
    </div>
  );
}
