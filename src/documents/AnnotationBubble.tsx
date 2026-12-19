import { Show, createSignal, untrack, type JSX } from 'solid-js';
import { createHighlightedMarkdown } from '../lib/marked-shiki';
import { mod } from '../lib/platform';
import { store } from '../store/core';
import { getProject } from '../store/projects';
import { documentAgentSupport } from '../../electron/documents/shared';
import {
  annotationEdit,
  askDocumentAnnotation,
  deleteDocumentAnnotation,
  documentMainAgentId,
  documentStore,
  updateDocumentAnnotationText,
} from './store';
import type { DocumentAnnotation } from './types';
import { PencilIcon, TrashIcon } from '../components/icons';

interface AnnotationBubbleProps {
  annotation: DocumentAnnotation;
  /** In the comments list, the numbered passage link also shows the comment text. */
  entry?: () => JSX.Element;
  /** In the comments list, the number and quoted words, kept above the text while it is edited. */
  entryHead?: () => JSX.Element;
  removeLabel?: string;
  /** The passage could not be found in the current version. */
  detached?: boolean;
}

/** Short enough to sit beside the badges in the meta line. */
function shortTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

/** The agent that answered, or the document's main agent, to ask a question again. */
function retryAgent(annotation: DocumentAnnotation) {
  const agents = store.availableAgents.filter(
    (a) => a.available !== false && documentAgentSupport(a.id).headless,
  );
  const project = documentStore.projectId ? getProject(documentStore.projectId) : undefined;
  const wanted = annotation.answer?.agentId ?? documentMainAgentId(project);
  return agents.find((a) => a.id === wanted) ?? agents[0];
}

/**
 * A comment beside the document: its text, with Edit and Remove. Delete or
 * Backspace on a focused bubble removes it, with undo in the toolbar instead of
 * a confirmation. A question shows its answer, or why there is none, with Ask
 * again.
 */
export function AnnotationBubble(props: AnnotationBubbleProps) {
  const edit = untrack(() => annotationEdit(props.annotation.id));
  const editing = () => edit.draft !== undefined;
  const draft = () => edit.draft ?? '';
  const [saving, setSaving] = createSignal(false);
  const answerHtml = createHighlightedMarkdown(() => props.annotation.answer?.text);
  const isQuestion = () => props.annotation.kind === 'question';
  const status = () => props.annotation.answerStatus;

  function handleKeyDown(e: KeyboardEvent) {
    if (editing() || edit.removing) return;
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      void deleteDocumentAnnotation(props.annotation.id);
    }
  }

  function startEdit() {
    if (!edit.removing) edit.set(props.annotation.text);
  }

  async function commitEdit() {
    if (!draft().trim() || saving()) return;
    setSaving(true);
    try {
      const submitted = draft();
      if (
        (await updateDocumentAnnotationText(props.annotation.id, submitted.trim())) &&
        draft() === submitted
      )
        edit.set(undefined);
    } finally {
      setSaving(false);
    }
  }

  const kindLabel = () => (isQuestion() ? 'Question' : 'Comment');

  return (
    <div
      class="docws-bubble"
      data-annotation-id={props.annotation.id}
      classList={{
        'is-detached': props.detached === true,
        'is-question': isQuestion(),
      }}
      tabIndex={props.entry ? -1 : 0}
      role="group"
      aria-label={`${kindLabel()}: ${props.annotation.text.slice(0, 80)}`}
      onKeyDown={handleKeyDown}
    >
      <Show when={props.detached}>
        <div class="docws-bubble-quote" title="Passage as it was when the comment was written">
          {props.annotation.anchor.quote.slice(0, 300)}
        </div>
      </Show>
      {/* Edited in place: the text keeps its size, place and line breaks, since
          the buttons beside it keep their room while hidden. */}
      <div class="docws-bubble-main">
        <Show
          when={editing()}
          fallback={
            props.entry?.() ?? (
              <div class="docws-bubble-text" onDblClick={startEdit} title="Double-click to edit">
                {props.annotation.text}
              </div>
            )
          }
        >
          <div class="docws-bubble-editing">
            {props.entryHead?.()}
            <textarea
              class="docws-bubble-edit"
              aria-label="Edit comment"
              disabled={saving()}
              value={draft()}
              onInput={(e) => edit.set(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  edit.set(undefined);
                }
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  e.stopPropagation();
                  void commitEdit();
                }
              }}
              ref={(el) => requestAnimationFrame(() => el.focus())}
            />
          </div>
        </Show>
        <div class="docws-bubble-actions" classList={{ 'is-editing': editing() }}>
          <button
            type="button"
            class="docws-icon-btn"
            aria-label={isQuestion() ? 'Edit question' : 'Edit comment'}
            title={isQuestion() ? 'Edit question' : 'Edit comment'}
            disabled={edit.removing}
            onClick={startEdit}
          >
            <PencilIcon size={12} />
          </button>
          <button
            type="button"
            class="docws-icon-btn docws-btn-danger"
            aria-label={props.removeLabel ?? 'Remove'}
            title="Remove (Del). Undo from the toolbar."
            disabled={edit.removing}
            onClick={() => void deleteDocumentAnnotation(props.annotation.id)}
          >
            <TrashIcon size={12} />
          </button>
        </div>
      </div>
      <Show
        when={editing()}
        fallback={
          <div class="docws-bubble-meta">
            <Show when={props.detached}>
              <span
                class="docws-badge docws-badge-stale"
                title="The passage this was attached to is no longer in the document"
              >
                detached
              </span>
            </Show>
            <time
              class="docws-bubble-time"
              dateTime={props.annotation.createdAt}
              title={new Date(props.annotation.createdAt).toLocaleString()}
            >
              {shortTime(props.annotation.createdAt)}
            </time>
          </div>
        }
      >
        <div class="docws-run-actions docws-bubble-edit-actions">
          <button
            type="button"
            class="docws-btn docws-btn-sm docws-btn-primary"
            disabled={saving() || !draft().trim()}
            title={`${mod}+Enter to save`}
            onClick={() => void commitEdit()}
          >
            {saving() ? 'Saving…' : 'Save comment'}
          </button>
          <button
            type="button"
            class="docws-btn docws-btn-sm"
            disabled={saving()}
            onClick={() => edit.set(undefined)}
          >
            Cancel
          </button>
        </div>
      </Show>
      <Show when={isQuestion()}>
        <div class="docws-bubble-answer">
          <Show when={status() === 'pending'}>
            <div class="docws-bubble-pending">
              <span class="docws-dot docws-dot-running" /> Waiting for the agent…
            </div>
          </Show>
          <Show when={status() === 'failed'}>
            <div class="docws-error">
              {props.annotation.answerError ?? 'The agent gave no answer.'}
            </div>
          </Show>
          <Show
            when={
              status() !== 'pending' && !props.annotation.answer && retryAgent(props.annotation)
            }
          >
            {(agent) => (
              <div class="docws-run-actions">
                <button
                  type="button"
                  class="docws-btn docws-btn-sm"
                  title={`Ask ${agent().name} again`}
                  onClick={() => void askDocumentAnnotation(props.annotation.id, agent())}
                >
                  Ask again
                </button>
              </div>
            )}
          </Show>
          <Show when={props.annotation.answer}>
            {(answer) => (
              <>
                <div class="docws-bubble-answer-head">
                  <span class="docws-badge">answer</span>
                  <span>{answer().agentName}</span>
                  <Show when={status() === 'answered' && props.annotation.answerError}>
                    <span class="docws-warning">{props.annotation.answerError}</span>
                  </Show>
                </div>
                {/* eslint-disable-next-line solid/no-innerhtml -- DOMPurify-sanitized markdown from the agent's answer */}
                <div class="plan-markdown docws-bubble-answer-body" innerHTML={answerHtml()} />
              </>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}
