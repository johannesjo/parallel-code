import { For, Show, createMemo, createSignal, untrack } from 'solid-js';
import { store } from '../store/core';
import { getProject } from '../store/projects';
import { documentAgentSupport } from '../../electron/documents/shared';
import { createAnchor, unplacedAnchor, withExcerpt } from './annotation-anchor';
import { isUnplacedSelection, readableQuote } from './page-selection-blocks';
import { afterPress, onPressOutside } from './press';
import type { DocumentBlock } from './markdown-blocks';
import {
  activeDocumentPath,
  addDocumentAnnotation,
  documentMainAgentId,
  documentStore,
  setDocumentComposerDraft,
  type DocumentSelection,
} from './store';
import { focusAnnotation } from './workspace-ui';
import { CloseIcon } from '../components/icons';

interface AskComposerProps {
  /** The picked passage; a question needs one. */
  selection: DocumentSelection | null;
  blocks: DocumentBlock[];
  onClose: () => void;
}

/**
 * Asks about the picked passage. A separate read-only agent answers once,
 * beside the passage; the document's task and its terminal are not involved.
 */
export function AskComposer(props: AskComposerProps) {
  const [question, setQuestion] = createSignal(
    untrack(() => documentStore.composerDraft?.text ?? ''),
  );
  const [asking, setAsking] = createSignal(false);
  const project = () => (documentStore.projectId ? getProject(documentStore.projectId) : undefined);
  const agents = createMemo(() =>
    store.availableAgents.filter(
      (a) => a.available !== false && documentAgentSupport(a.id).headless,
    ),
  );
  const [agentId, setAgentId] = createSignal(untrack(() => documentMainAgentId(project())));
  const agent = () => agents().find((a) => a.id === agentId()) ?? agents()[0];
  const passage = () =>
    props.selection && !props.selection.wholeDocument ? props.selection : null;
  const canAsk = () => !!question().trim() && !!passage() && !!agent() && !asking();

  function anchor(s: DocumentSelection) {
    const path = activeDocumentPath() ?? project()?.documentPath ?? '';
    const sha = documentStore.snapshot?.headSha ?? null;
    return isUnplacedSelection(s)
      ? unplacedAnchor(path, sha, s.quote)
      : withExcerpt(createAnchor(props.blocks, s.startBlock, s.endBlock, path, sha), s.excerpt);
  }

  async function ask() {
    const s = passage();
    const asked = agent();
    if (!canAsk() || !s || !asked) return;
    setAsking(true);
    try {
      const saved = await addDocumentAnnotation('question', question().trim(), anchor(s), asked);
      if (!saved) return;
      props.onClose();
      // Opens the question at its passage, where the answer will appear.
      focusAnnotation(saved.id);
    } finally {
      setAsking(false);
    }
  }

  // An empty question is quick to reopen, so a click anywhere else puts it
  // away; a written one waits to be sent or closed.
  let rootRef: HTMLDivElement | undefined;
  onPressOutside(
    () => rootRef,
    // eslint-disable-next-line solid/reactivity -- runs on a press, reading the draft as it is then
    () => {
      if (!question().trim()) props.onClose();
    },
  );

  function handleKeyDown(e: KeyboardEvent) {
    // Enter and Escape mid-composition belong to the IME (229 is the legacy signal).
    if (e.isComposing || e.keyCode === 229) return;
    // The task terminal underneath treats Enter as its send shortcut.
    if (e.key === 'Enter') e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void ask();
    }
  }

  return (
    <div
      ref={rootRef}
      class="docws-composer is-scoped"
      role="dialog"
      aria-label="Ask about this passage"
    >
      <div class="docws-composer-head">
        <span class="docws-composer-title">Ask about this passage</span>
        <button
          type="button"
          class="docws-composer-close"
          aria-label="Close"
          title="Close · Esc"
          onClick={() => props.onClose()}
        >
          <CloseIcon size={14} />
        </button>
      </div>
      <Show when={passage()}>
        {(s) => (
          <div class="docws-composer-quote">
            {readableQuote(
              s().quote,
              documentStore.snapshot?.content,
              isUnplacedSelection(s()),
            ).slice(0, 400)}
          </div>
        )}
      </Show>
      <textarea
        aria-label="Question"
        placeholder="What do you want to know?"
        value={question()}
        disabled={asking()}
        ref={(el) =>
          requestAnimationFrame(() => afterPress(() => el.focus({ preventScroll: true })))
        }
        onKeyDown={handleKeyDown}
        onInput={(e) => {
          setQuestion(e.currentTarget.value);
          setDocumentComposerDraft({
            ...documentStore.composerDraft,
            text: e.currentTarget.value,
            mode: 'question',
          });
        }}
      />
      <div class="docws-composer-footer">
        <span class="docws-composer-hint">
          {!passage()
            ? 'Select a passage to ask about. Your text is kept.'
            : agents().length === 0
              ? 'No installed agent can answer questions.'
              : ''}
        </span>
        <Show when={agents().length > 1}>
          <select
            class="docws-select"
            aria-label="Agent to ask"
            value={agent()?.id ?? ''}
            onChange={(e) => setAgentId(e.currentTarget.value)}
          >
            <For each={agents()}>{(a) => <option value={a.id}>{a.name}</option>}</For>
          </select>
        </Show>
        <button
          type="button"
          class="docws-btn docws-btn-sm docws-btn-primary"
          disabled={!canAsk()}
          title={agent() ? `${agent()?.name} answers beside the passage` : undefined}
          onClick={() => void ask()}
        >
          {asking() ? 'Asking…' : 'Ask'}
        </button>
      </div>
    </div>
  );
}
