import { For, Show } from 'solid-js';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import type { QualityFinding } from '../lib/quality-findings';
import type { ReviewAnnotation } from './review-types';
import { ReviewCommentText } from './ReviewCommentText';
import { QualityFindingSidebarItem } from './QualityFindingSidebarItem';
import { SendIcon } from './icons';

interface ReviewSidebarProps {
  annotations: ReviewAnnotation[];
  findings: QualityFinding[];
  selectedFindingIds: ReadonlySet<string>;
  canSubmit: boolean;
  submitting: boolean;
  onDismiss: (id: string) => void;
  onUpdate: (id: string, comment: string) => void;
  onScrollTo: (annotation: ReviewAnnotation) => void;
  onSubmit: () => void;
  onFindingSelected: (id: string, selected: boolean) => void;
  onFindingDismiss: (id: string) => void;
  onFindingScrollTo: (finding: QualityFinding) => void;
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '...' : text;
}

function SidebarAnnotationItem(props: {
  annotation: ReviewAnnotation;
  onDismiss: () => void;
  onUpdate: (comment: string) => void;
  onScrollTo: () => void;
}) {
  const location = () =>
    `${props.annotation.filePath}:${props.annotation.startLine}-${props.annotation.endLine}`;

  return (
    <div
      class="diff-note"
      onClick={() => props.onScrollTo()}
      style={{
        padding: '8px 10px',
        'margin-bottom': '6px',
        'border-left': `3px solid ${theme.warning}`,
        'border-radius': '0 4px 4px 0',
        background: 'color-mix(in srgb, var(--fg) 3%, transparent)',
        cursor: 'pointer',
        position: 'relative',
      }}
    >
      {/* Dismiss button */}
      <button
        onClick={(e) => {
          e.stopPropagation();
          props.onDismiss();
        }}
        aria-label="Dismiss comment"
        style={{
          position: 'absolute',
          top: '4px',
          right: '4px',
          background: 'transparent',
          border: 'none',
          color: theme.fgSubtle,
          cursor: 'pointer',
          padding: '2px 4px',
          'font-size': sf(12),
          'line-height': '1',
          'border-radius': '2px',
        }}
      >
        &times;
      </button>

      {/* File path + line range. A button so the keyboard can do what a click on the item does. */}
      <button
        type="button"
        aria-label={`Go to ${location()}`}
        style={{
          display: 'block',
          width: '100%',
          'font-size': sf(11),
          color: theme.fgSubtle,
          'font-family': "'JetBrains Mono', monospace",
          'line-height': 'inherit',
          'text-align': 'left',
          overflow: 'hidden',
          'text-overflow': 'ellipsis',
          'white-space': 'nowrap',
          padding: '0 16px 0 0',
          border: 'none',
          background: 'none',
          cursor: 'pointer',
        }}
      >
        {location()}
      </button>

      {/* Code snippet */}
      <div
        style={{
          'font-size': sf(11),
          color: theme.fgMuted,
          'font-family': "'JetBrains Mono', monospace",
          'max-height': '2.4em',
          overflow: 'hidden',
          'margin-top': '2px',
        }}
      >
        {truncate(props.annotation.selectedText, 120)}
      </div>

      <ReviewCommentText
        id={props.annotation.id}
        place="sidebar"
        comment={props.annotation.comment}
        fontSize={12}
        onUpdate={props.onUpdate}
      />
    </div>
  );
}

export function ReviewSidebar(props: ReviewSidebarProps) {
  const submissionCount = () => props.annotations.length + props.selectedFindingIds.size;
  const canSend = () => props.canSubmit && submissionCount() > 0;
  const sendTitle = () => {
    if (props.submitting) return 'Sending review...';
    if (!props.canSubmit) return 'No agent available to receive review';
    if (submissionCount() === 0) return 'Select at least one finding';
    return undefined;
  };

  return (
    <div
      class="review-sidebar-list"
      style={{
        // As tall as the viewer, so a long list scrolls and leaves the button below it in reach.
        flex: '1',
        'min-height': '0',
        width: '300px',
        'min-width': '300px',
        'border-left': `1px solid ${theme.border}`,
        display: 'flex',
        'flex-direction': 'column',
        background: theme.bgElevated,
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '10px 14px',
          'border-bottom': `1px solid ${theme.border}`,
          'font-weight': '600',
          'font-size': sf(13),
          color: theme.fg,
        }}
      >
        Review ({props.annotations.length + props.findings.length})
      </div>

      {/* Scrollable list */}
      <div
        style={{
          flex: '1',
          'overflow-y': 'auto',
          padding: '8px',
        }}
      >
        <Show when={props.findings.length > 0}>
          <div
            style={{
              color: theme.fgMuted,
              'font-size': sf(11),
              'font-weight': '700',
              'text-transform': 'var(--label-case, uppercase)',
              'margin-bottom': '6px',
            }}
          >
            Automated findings ({props.findings.length})
          </div>
          <For each={props.findings}>
            {(finding) => (
              <QualityFindingSidebarItem
                finding={finding}
                selected={props.selectedFindingIds.has(finding.id)}
                onSelected={(selected) => props.onFindingSelected(finding.id, selected)}
                onDismiss={() => props.onFindingDismiss(finding.id)}
                onScrollTo={() => props.onFindingScrollTo(finding)}
              />
            )}
          </For>
        </Show>
        <Show when={props.annotations.length > 0}>
          <div
            style={{
              color: theme.fgMuted,
              'font-size': sf(11),
              'font-weight': '700',
              'text-transform': 'var(--label-case, uppercase)',
              margin: props.findings.length > 0 ? '12px 0 6px' : '0 0 6px',
            }}
          >
            Human comments ({props.annotations.length})
          </div>
        </Show>
        <For each={props.annotations}>
          {(annotation) => (
            <SidebarAnnotationItem
              annotation={annotation}
              onDismiss={() => props.onDismiss(annotation.id)}
              onUpdate={(comment) => props.onUpdate(annotation.id, comment)}
              onScrollTo={() => props.onScrollTo(annotation)}
            />
          )}
        </For>
      </div>

      {/* Footer */}
      <div
        style={{
          padding: '8px',
          'border-top': `1px solid ${theme.border}`,
        }}
      >
        <button
          type="button"
          aria-label="Send review to agent"
          class="btn-secondary btn-with-icon"
          onClick={() => props.onSubmit()}
          disabled={!canSend()}
          style={{
            width: '100%',
            // Routine action: neutral surface, full-strength text once there is something to send.
            background: theme.bgInput,
            color: canSend() ? theme.fg : theme.fgSubtle,
            border: `1px solid ${canSend() ? theme.border : theme.borderSubtle}`,
            'font-weight': '600',
            'font-size': sf(12),
            padding: '7px 12px',
            'border-radius': 'var(--radius-xs)',
            cursor: canSend() ? 'pointer' : 'default',
          }}
          title={sendTitle()}
        >
          <SendIcon size={12} />
          {props.submitting ? 'Sending...' : `Send to agent (${submissionCount()})`}
        </button>
      </div>
    </div>
  );
}
