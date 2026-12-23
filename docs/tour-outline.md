# Tour outline: slide cards, nested answers and saved tours

Builds on [guided-understanding-plan.md](guided-understanding-plan.md) and
[tour-polish-plan.md](tour-polish-plan.md). Goal: a quick overview of a subject
that the reader can dive in and out of, keep, and hand to the agent.

## What the reader sees

- **Slide cards.** Plan, document and agent (concept) tours write each card as a
  slide: the title is the claim, two to five short points back it, and any prose
  sits in collapsed **Notes**. Comparison and flow cards keep their visual with a
  one-line caption. File tours and change tours keep prose bodies; code tours are
  to be evaluated separately.
- **Answers are cards.** Ask, Go deeper, a suggested question, or the `›` on a
  single point adds the answer as child cards of the card on screen, at any depth
  up to five levels, and opens the first one. The answers stack below the card
  they answer, which moves up as the reader goes down into them; the card on
  screen slides to the middle, and the cards around it stay dimmed until clicked.
  A line above an answer names the question and leads back to the card it
  answers; an answer lists its own answers at its foot.
- **Outline.** Where the window is at least 960px wide, a quiet tree of every
  card title stands to the right of the card. The path to the card on screen is
  open; other branches open from their twisty. On narrower windows the list icon
  shows the same tree in the card's place.
- **Keys.** ← and → move between the tour's own cards, from an answer too. ↓
  reads on through the answers under a tour card, into each card's answers first,
  and after the last one goes to the ask field; ↑ steps back to the answer above
  or out to the card answered, and from the ask field back to the cards. Home and
  End jump to the first and last tour card. Enter, from Next or the card, goes to
  the ask field.
- **Where an answer sits.** The line above an answer also says which of the
  answers to its question it is, such as "Answer 2 of 3". A question still being
  answered stays visible from any card: the ask field names the card it was asked
  on, and Cancel stops it.
- **Limits.** Answers nest five levels deep, and a tour stops taking questions
  before an answer could take it past the 200 cards or 512 KB a saved file may
  hold. The ask field then says which limit was reached, and Go deeper gives way
  to **Continue in chat**, which references the card in the agent chat.

## Saving and reopening

**Save tour** (in the tour's **More tour actions** menu) writes the tour, with every answer, to
`<subject>.tour.md` at the root of the task's worktree. A first save never
overwrites: an existing file of that name moves the tour to `-2`, `-3` and so on.
After that, each new answer updates the same file, and a quiet line in the top
row says **Saving…**, **Saved · name** (press it to open the file on the
canvas) or, when an update failed, **Not saved · Retry**, which writes the
answers the file is missing. The file is an ordinary
untracked file: commit it to keep it with the branch, or it goes when the
worktree is removed.

Open a `.tour.md` file on the canvas and press **Open tour**: it opens as a tour
straight away, with no provider call, and follow-ups replay the plan, document or
file it names as its source (or the cards themselves when that is gone). A
reopened file is a tour of its own: it never replaces a tour generated from the
same document, so answers not yet saved there are kept. That holds for a file
saved a moment ago too, and reopening reads the plan, document or file afresh, so
a follow-up replays it as it reads now. It is the file's record,
so it offers no Rework or Regenerate; the document's own **Take tour** makes a
new tour.

### File format

```text
---
parallel-code-tour: 1
kind: document
subject: "docs/cache.md"
source: "docs/cache.md"
---

# docs/cache.md

## Reads dominate

<!-- tour-card {"tone":"important","fields":["label","points","notes"]} -->
**KEY DECISION**

- 90% of calls are reads
- Cache hits skip the database

<details><summary>Notes</summary>

Measured over the last week.

</details>

### Hits are measured weekly

<!-- tour-card {"question":"How do we know?","fields":["label","points"]} -->
...
```

Each card is a heading one level below its parent's, so the file reads as an
outline on GitHub and can be edited by hand or by the agent. The HTML comment
carries what Markdown cannot show: tone, form, the question a card answers,
suggested questions, and `fields`, the blocks the card has. With `fields` each
block is read only from where the writer puts it, so a table, a text fence or a
list in a prose body stays body. A card without the comment is read loosely: a
list is its points, a two-column table its comparison, a text fence its
diagram, and a heading alone is a valid card. Card text never starts a heading
of its own (such lines are written as `\#`) and never leaves a fence open.

Edits made to the file outside the tour are never overwritten, and a removed
file is not brought back. When the next answer would replace a file that changed
or went away since the tour last wrote or read it, the tour lets go of the file
and says so, and drops any updates queued behind that one; open the file again,
or save the tour as a new file. Every replacing write names the text it expects
to find, and the backend refuses one that does not.

## Referencing a card in the chat

**Reference in chat** (in the same menu) closes the tour and appends the card on screen to
the task's prompt draft: the tour, the titles above it, the question it answers,
its content and, when saved, the file to read for the rest. Nothing is sent until
the user sends it. Reopening the tour keeps the reader's place.

## Where it lives

| Concern                       | Module                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| Slide fields and validation   | `src/lib/understanding-tour.ts`, caps in `electron/shared/understanding-limits.ts`   |
| Slide prompt rules            | `src/lib/understanding-prompt.ts`, `tour_publish` in `electron/mcp/mcp-tool-list.ts` |
| Tree and reading order        | `src/lib/tour-tree.ts`                                                               |
| Tree state, save, restore     | `src/lib/create-understanding-tour.ts`                                               |
| Markdown file and chat format | `src/lib/tour-file.ts`                                                               |
| Writing into the worktree     | `electron/ipc/tour-files.ts` (`SaveTourFile`)                                        |
| Viewer                        | `src/components/UnderstandingTourDialog.tsx`, `src/components/understanding/`        |
| Tour played on a document     | `src/documents/tour/` (see below)                                                    |

`SaveTourFile` only writes `.tour.md` files, only into folders whose real path is
inside the worktree, never through a symlink, and never into `.git` or the app's
folders.

## On the document itself

A tour of a document or a plan plays on the rendered text instead of in the
dialog (`docs/document-workspaces.md`, **Take a tour**): in a document workspace
on the page itself, in a task in a read-only view of the text that **Take tour**
opens (`TaskTourDialog`). The dialog keeps the tours with no page to play on: a
code file's, an agent's, and a saved `.tour.md`. Nothing about the
card format changes: a stop is anchored by the card's `source` quote, which the
tour request asks for on every card, and the request for an answer on every card
the document backs, so an answer without one is shown as not backed by the document. `quote-locator.ts` finds the quote in the
text the reader sees, across Markdown markers and an ellipsis, and takes words
the document repeats where the reading has got to; a card whose quote is not
found falls back to its block, then to the nearest stop above it. The spotlight
covers the quote's whole block while that is a short read, else only its lines.
An answer that quotes nothing stays on the passage its question was asked
about. `placement.ts` is the geometry (which side the balloon takes, the leader
line, how far to scroll, where the pins sit), `create-tour-frame.ts` keeps it on the
passage while the document scrolls or re-renders, and `tour-notes.ts` turns the
reader's questions and unclear marks into the brief a rewrite starts from.

In a document workspace a tour can also be checked against the code. The choice
is `codeCheck` on the tour input, off unless **Check against the code** is ticked;
with it the request runs as `understand-code`, which may read the repository, and
asks for an `outdated` list beside the cards, and every answer may carry a `cite`.
Nothing the model names is shown unchecked: `src/lib/tour-citations.ts` sends each
file, line and quoted line to `verify_tour_citations`
(`electron/ipc/tour-citations.ts`), which reads only inside the worktree and
answers with the line the quoted code is really on, or none. The quote has to be
there as whole words: one that stops inside a name or a number is not on the line. A
report or citation without a line is dropped, and the tour counts the reports left out
(`unconfirmed`) for the notes to say so. A tour written without the check does
not stand in for one asked to check; the other way round it does.

The folder a check reads is `codeFolder` on the tour's options, not always the
project folder: a quick edit's project is a private copy holding the document alone.
The workspace asks `document_code_folder` (`electron/documents/code-folder.ts`),
which answers with the folder of a document project from an older version, with the repository a quick
edit's original lies in, or with none where no code is found, the lookup fails, or
the folder is the home folder or holds it. With none the check is not offered, and
saved notes that cite code are left unread and unsaved, as they are when their check
fails: the code may only be out of reach. Until the answer is in, no saved notes are
read. A tour without the check still runs in the project folder.

`create-tour-marks.ts` holds what the reader marked and ticked, by what each note
is about, not by the tour that raised it. A document workspace passes
`keepsNotes`, and the notes are then saved through `load_document_tour_notes` and
`save_document_tour_notes` (`electron/documents/tour-notes.ts`) in
`.parallel/tour-notes.json`, one entry per document with a fingerprint of its
text. They are read when a tour starts, offered only for the same text, and their
citations are checked again first. If that check fails, nothing is offered and
nothing is written over the file, which also leaves the marks made on that tour
unsaved.

`peek()` on the tour controller tells which finished tour `open()` would show,
without showing or dropping it. The document workspace uses it for the route
before the tour (`TourRoute.tsx`): the rail in its preview mode, where a pin
starts the tour at its stop.

The concept behind it, and what of it is still open, is in
`docs/document-tours-concept.md`.

## Not done yet

- Editing cards or the outline in the app; the saved file can be edited instead.
- Saving, reworking or copying a tour while it plays on a document or plan. Those
  live in the card view: in a task, a plan or document tour switched to cards can
  be saved and copied, but not reworked; a document workspace's tour has no card
  view. A `.tour.md` saved earlier still opens as cards.
- Carrying a document's saved notes over to a changed text. They are offered for the
  text they were raised on and replaced by the next note on the new one.
- Showing the route before a tour after a restart or in a newly opened document view.
  The route is that of the tour kept in memory, and the tour itself is not saved.
- In a task's tour of its plan or document: the check against the code, saved notes
  and the route before the tour. Those are in the document workspace only.
- Letting the agent add answers under a given card through MCP.
- Showing two cards side by side.
- Reloading an open tour when its file changes on disk; reopening it reads the
  file again.
