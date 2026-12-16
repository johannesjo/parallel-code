import { For, Show, createMemo } from 'solid-js';
import type { Project } from '../store/types';
import { AnnotationBubble } from './AnnotationBubble';
import { HTML_PAGE_PATH, runsScripts } from './LivePage';
import { documentStore, setCommentMessage } from './store';
import { readableQuote } from './page-selection-blocks';
import { isUnplacedAnchor } from './annotation-anchor';
import { focusAnnotation } from './workspace-ui';
import { leaveVersion } from './history-selection';
import { isTextRemoved, openComments } from './comment-list';
import {
  commentMessage,
  editingComments,
  sendOpenComments,
  sendingComments,
} from './send-comments';

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * The document's comments, numbered as their marks in the text are, and the
 * one message that sends them to the agent together. Sent comments leave the
 * list; until then they stay, also after the document is closed.
 */
export function CommentsPanel(props: { project: Project }) {
  const comments = openComments;
  const scripted = createMemo(() => runsScripts(documentStore.snapshot?.content));
  return (
    <>
      <div class="docws-rail-list" aria-label="Document comments">
        <Show
          when={comments().length > 0}
          fallback={<div class="docws-empty">Comments you place on the document appear here.</div>}
        >
          <For each={comments()}>
            {(comment, index) => (
              <div class="docws-comment-row" data-comment-row={comment.id}>
                <AnnotationBubble
                  annotation={comment}
                  removeLabel={`Remove comment ${index() + 1}`}
                  entry={() => (
                    <button
                      type="button"
                      class="docws-note-entry"
                      disabled={isTextRemoved(comment.id)}
                      onClick={() => {
                        leaveVersion();
                        focusAnnotation(comment.id);
                      }}
                    >
                      <span class="docws-comment-head">
                        <span class="docws-comment-number" aria-hidden="true">
                          {index() + 1}
                        </span>
                        <span class="docws-comment-quote">
                          {oneLine(
                            readableQuote(
                              comment.anchor.quote,
                              documentStore.snapshot?.content,
                              isTextRemoved(comment.id) && isUnplacedAnchor(comment.anchor),
                            ),
                          )}
                        </span>
                        <Show when={isTextRemoved(comment.id)}>
                          <em class="docws-comment-removed">Not in the text</em>
                        </Show>
                      </span>
                      <Show
                        when={
                          !isTextRemoved(comment.id) &&
                          HTML_PAGE_PATH.test(comment.anchor.path) &&
                          scripted()
                        }
                      >
                        <span class="docws-comment-source">Show in source</span>
                      </Show>
                      <span>{comment.text}</span>
                    </button>
                  )}
                />
              </div>
            )}
          </For>
        </Show>
      </div>
      <div class="docws-comments-foot">
        <textarea
          class="docws-note"
          aria-label="Message to the agent (optional)"
          placeholder="Message to the agent (optional)"
          rows={2}
          value={commentMessage()}
          onInput={(e) => setCommentMessage(e.currentTarget.value)}
        />
        <button
          type="button"
          class="docws-btn docws-btn-sm docws-btn-primary docws-notes-send"
          title={
            editingComments()
              ? 'Save or cancel your edits before sending'
              : 'Send every comment on this document to the agent in one message'
          }
          disabled={comments().length === 0 || sendingComments() || editingComments()}
          onClick={() => void sendOpenComments(props.project)}
        >
          {editingComments()
            ? 'Save or cancel edits to send'
            : comments().length === 0
              ? 'Send comments'
              : `Send ${comments().length} ${comments().length === 1 ? 'comment' : 'comments'}`}
        </button>
      </div>
    </>
  );
}
