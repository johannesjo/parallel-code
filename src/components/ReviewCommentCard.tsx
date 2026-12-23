import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { ReviewCommentText } from './ReviewCommentText';
import type { ReviewAnnotation } from './review-types';

interface ReviewCommentCardProps {
  annotation: ReviewAnnotation;
  onDismiss: () => void;
  onUpdate?: (comment: string) => void;
}

export function ReviewCommentCard(props: ReviewCommentCardProps) {
  const locationLabel = () => {
    // Plan annotations store "file § Section" in filePath — show section name
    const sectionIdx = props.annotation.filePath.indexOf('\u00A7');
    if (sectionIdx !== -1) {
      return props.annotation.filePath.slice(sectionIdx + 1).trim();
    }
    return props.annotation.startLine === props.annotation.endLine
      ? `line ${props.annotation.startLine}`
      : `lines ${props.annotation.startLine}\u2013${props.annotation.endLine}`;
  };

  return (
    <div
      class="diff-note"
      style={{
        margin: '4px 40px 4px 80px',
        'max-width': '560px',
        'border-left': `3px solid ${theme.warning}`,
        'border-radius': '0 4px 4px 0',
        background: theme.bgElevated,
        padding: '8px 12px',
        'font-family': 'var(--font-ui)',
      }}
    >
      {/* Header row */}
      <div
        style={{
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'space-between',
        }}
      >
        <span
          style={{
            'font-size': sf(12),
            color: theme.warning,
          }}
        >
          Review &middot; {locationLabel()}
        </span>
        <button
          onClick={() => props.onDismiss()}
          style={{
            background: 'transparent',
            border: 'none',
            color: theme.fgMuted,
            cursor: 'pointer',
            padding: '2px 4px',
            'border-radius': 'var(--radius-xs)',
            'font-size': sf(15),
            'line-height': '1',
          }}
          title="Dismiss"
        >
          &times;
        </button>
      </div>

      <ReviewCommentText
        id={props.annotation.id}
        place="diff"
        comment={props.annotation.comment}
        fontSize={13}
        onUpdate={props.onUpdate}
      />
    </div>
  );
}
