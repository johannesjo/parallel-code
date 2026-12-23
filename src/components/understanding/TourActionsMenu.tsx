import { MoreMenu, type MenuAction } from '../chat/MoreMenu';
import { CopyIcon, KebabIcon, MentionIcon, PencilIcon, SaveIcon } from '../icons';
import { errMessage } from '../../lib/log';
import { showNotification } from '../../store/store';

/**
 * A tour's less used actions behind one button, so the top row keeps to where
 * the reader is and how the tour is shown. An absent handler hides its action.
 */
export function TourActionsMenu(props: {
  markdown: () => string;
  /** Until the tour has a file; after that its state shows in the top row. */
  onSave?: () => void;
  onReference?: () => void;
  onRework?: () => void;
}) {
  function copy(): void {
    navigator.clipboard
      .writeText(props.markdown())
      .then(() => showNotification('Tour copied as Markdown'))
      .catch((error: unknown) =>
        showNotification(`Could not copy the tour: ${errMessage(error)}`, { tone: 'error' }),
      );
  }

  const items = (): MenuAction[] => [
    {
      label: 'Copy tour as Markdown',
      icon: <CopyIcon size={14} />,
      title: 'For a PR description, review comment or notes',
      run: copy,
    },
    ...action(props.onSave, {
      label: 'Save tour',
      icon: <SaveIcon size={14} />,
      title: 'Save to the worktree as Markdown, to reopen or share',
    }),
    ...action(props.onReference, {
      label: 'Reference in chat',
      icon: <MentionIcon size={14} />,
      title: 'Reference this card in the agent chat',
    }),
    ...action(props.onRework, {
      label: 'Rework tour',
      icon: <PencilIcon size={14} />,
      title: 'Rework tour with your own instructions',
    }),
  ];

  return (
    <MoreMenu
      items={items()}
      label="More tour actions"
      icon={<KebabIcon size={14} />}
      iconOnly
      class="tour-icon"
      // The tour dialog is raised above the layer menus open in by default.
      layer="var(--z-floating)"
    />
  );
}

function action(run: (() => void) | undefined, entry: Omit<MenuAction, 'run'>): MenuAction[] {
  return run ? [{ ...entry, run }] : [];
}
