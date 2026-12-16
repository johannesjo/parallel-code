import { For, Show, createMemo } from 'solid-js';
import type { Project } from '../store/types';
import { AnnotationBubble } from './AnnotationBubble';
import { HTML_PAGE_PATH, runsScripts } from './LivePage';
import { documentStore, setCommentMessage } from './store';
import { readableQuote } from './page-selection-blocks';
import { isUnplacedAnchor } from './annotation-anchor';
import { focusAnnotation, pointComment } from './workspace-ui';
import { leaveVersion } from './history-selection';
import { commentNumber, isTextRemoved, listedComments, openComments } from './comment-list';
import { isHtmlDocument } from './html-document';
import { plainMarkdownText } from '../lib/plain-markdown';
import type { DocumentAnnotation } from './types';
import {
  commentMessage,
  editingComments,
  sendOpenComments,
  sendingComments,
} from './send-comments';

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** What a comment is on, as one line: the words picked, else its passage, as the reader sees it. */
function quoteOf(comment: DocumentAnnotation): string {
  const content = documentStore.snapshot?.content;
  const text = readableQuote(
    comment.anchor.excerpt?.text ?? comment.anchor.quote,
    content,
    isTextRemoved(comment.id) && isUnplacedAnchor(comment.anchor),
  );
  return oneLine(isHtmlDocument(content) ? text : plainMarkdownText(text));
}

/**
 * The document's comments, numbered as their marks in the text are, and the
 * one message that sends them to the agent together. Sent comments leave the
 * list; until then they stay, also after the document is closed. A question an
 * agent is answering stands in its place with a spinner for its number, and
 * takes the number once answered.
 */
export function CommentsPanel(props: { project: Project }) {
  const comments = openComments;
  const scripted = createMemo(() => runsScripts(documentStore.snapshot?.content));
  return (
    <>
      <div class="docws-rail-list" aria-label="Document comments">
        <Show
          when={listedComments().length > 0}
          fallback={<div class="docws-empty">Comments you place on the document appear here.</div>}
        >
          <For each={listedComments()}>
            {(comment) => {
              // The number and quoted words, read above the comment and kept while it is edited.
              const passage = () => (
                <>
                  <span class="docws-comment-head">
                    <span
                      class="docws-comment-number"
                      classList={{ 'is-waiting': commentNumber(comment.id) === undefined }}
                      aria-hidden="true"
                    >
                      <Show
                        when={commentNumber(comment.id)}
                        fallback={<span class="inline-spinner" />}
                      >
                        {(n) => n()}
                      </Show>
                    </span>
                    <span class="docws-comment-quote">{quoteOf(comment)}</span>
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
                </>
              );
              return (
                // Pointing at a comment shades its passage in the editor.
                <div
                  class="docws-comment-row"
                  data-comment-row={comment.id}
                  onMouseEnter={() => pointComment(comment.id)}
                  onMouseLeave={() => pointComment(null)}
                  onFocusIn={() => pointComment(comment.id)}
                  onFocusOut={() => pointComment(null)}
                >
                  <AnnotationBubble
                    annotation={comment}
                    removeLabel={
                      commentNumber(comment.id)
                        ? `Remove comment ${commentNumber(comment.id)}`
                        : 'Remove question'
                    }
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
                        {passage()}
                        <span>{comment.text}</span>
                      </button>
                    )}
                    entryHead={passage}
                  />
                </div>
              );
            }}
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
