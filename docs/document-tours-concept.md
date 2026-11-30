# Document tours: the concept

The idea behind the tour that plays on a document. Using it is described in
`docs/document-workspaces.md` (**Take a tour**), the way it is built in `docs/tour-outline.md`
(**On the document itself**). The reading half of the concept is built. The half where the guide
checks the document against the code is the plan for a follow-up; **Where the build stands**
says which is which.

## The idea in one paragraph

Before, a tour was a deck of cards beside the work, and doc mode a toolbox around a document. Here
the document is the stage. The guide lights up one passage at a time and says, in a speech balloon
tied to that passage, what it means in plain words. You can ask the balloon anything, and the
answer points at the place in the document (or the code) that backs it. Whatever you had to ask,
could not follow, or the guide found to be wrong is collected quietly as notes for the document.
One button turns those notes into proposed changes that you accept or reject right where they
would land.

## What you see

| Piece                | What it does                                                                                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spotlight            | Dims the page and frames the passage the stop is about. In running text it marks the exact sentence.                                                                                                                                                     |
| Balloon              | The app's tour card in the theme's colours, tied to the passage by a thin leader line. Title is a takeaway, three plain points, suggested questions, a field to ask your own.                                                                            |
| Deep dive            | A question opens an answer in the same place. The spotlight moves to the passage that backs the answer. Earlier turns fold to one line you can step back to. Every answer says where it comes from: the doc, a file and line, or "neither answers this". |
| Your pick            | While touring, click any passage to ask about it. No stop has to exist for it.                                                                                                                                                                           |
| Route rail           | A thin strip on the right: numbered stops at their place in the document, red ticks where notes sit, a band for what is on screen. Click a number to jump or to start the tour there.                                                                    |
| Notes for the doc    | Fills up as a side effect of reading. Four kinds: out of date, missing, explained too late, unclear. Each says who raised it: the guide, your question, or you.                                                                                          |
| Improve the document | Sends the notes and your questions to an agent. Its changes come back as crossed-out and inserted text in the document, one balloon per change with Keep and Discard.                                                                                    |

## Why this is better than a deck of cards

- **Nothing to map in your head.** The explanation sits next to the thing it explains. A card
  tour shows a card and a file reference; you do the looking up.
- **Depth on demand, not up front.** A stop is three lines. Detail appears only when asked for,
  and it stacks like a conversation, not like a longer slide.
- **Reading improves the doc for free.** In doc mode you must decide to write a comment. Here a
  question the doc could not answer is already a finding, and the reader only confirms it.
- **The agent gets evidence, not opinions.** "The reader asked X, the doc does not say, the code
  says Y at this line" is a far better brief than "please improve this section".
- **One calm surface.** No side panel, no tabs, no mode switch. One balloon, one line, one rail.

## Where the build stands

Built, for Markdown documents and whole HTML pages:

- Spotlight, balloon with its leader line, and the route rail with a pin per stop and a tick
  where a note sits.
- Go deeper, suggested questions and your own question, each answered in the balloon; a click on
  any passage puts it up for a question.
- Notes from reading: a question the document does not answer, one it answers somewhere else,
  and a passage marked unclear.
- **Improve the document**, which hands the ticked notes to the existing Rewrite composer. The
  changes come back through the existing review of proposals.
- The same tour in a task, for its plan and for a Markdown document on its canvas. **Take Tour**
  opens the text in a read-only view for the tour to play on, and **Improve the document** puts
  the notes into the task's prompt, for its agent.

Not built:

- **Checking the document against the code.** No "out of date" notes, and so no line on a note
  saying who raised it: every note comes from the reader.
- **Answers that cite the code.** An answer is backed by a passage of the document or says that
  none backs it. It never names a file and line.
- **Notes that last.** They go with the tour, when the document changes or its view closes.
- **The route before the tour.** The rail appears once a tour runs, so a tour cannot start at a
  chosen stop.
- **Diagrams in a balloon.** The tour and every answer are asked for plain cards.
- **Keeping a tour.** A tour played on the page cannot be saved to a `.tour.md` file, reworked
  or copied, which the card tour it replaced in a task could.

## How it is built, against the plan

- **A tour stop is a tour card with an anchor.** Planned as a new `anchor: { block, quote? }` on
  each card. Built without a new field: the card's `source` quote is the anchor, found in the
  rendered text when the tour plays. The card model and the `.tour.md` file are unchanged.
- **Anchors survive edits.** Built as planned in its fallbacks: a quote that is not found falls
  back to its block, then to the nearest stop above it. A document that changes ends the tour,
  and the next one is written from the new text.
- **The layer floats over the document.** Built as planned: the spotlight, balloon and leader
  line are placed from on-screen rectangles, so a page's own styles cannot break them. The
  sentence mark uses the CSS Custom Highlight API, which colours text without changing the
  document.
- **Nothing waits on motion.** Built as planned: the balloon is readable at once, in the place it
  will have on arrival; the page scrolls under it in at most 250 ms and the leader line is drawn
  when the passage gets there.
- **Notes are doc-mode comments with a kind and an origin.** Not built this way: notes live with
  the tour on screen. Saving them where comments live is what would make them last.
- **The guide checks the doc against the code when it writes the tour.** Not built. That is
  where the "out of date" notes would come from, in the same agent turn that produces the tour.

## Decisions taken

1. **The balloon follows the theme.** First built as a white balloon on the dark page, the one
   loud element. That read as a foreign body in a dark theme, so the balloon is now the app's
   tour card: dark in a dark theme, with a border and shadow to lift it off the dimmed page.
2. **One tour for documents.** A document or a plan is toured on its own text everywhere: in a
   document workspace on the page being worked on, in a task in a read-only view of it. A code
   change has its tour beside the diff already. Cards remain for what has no page to play on: a
   code file's tour, an agent's, and a saved one.
3. **Notes are automatic.** A question the document could not answer becomes a note that is
   ticked for the rewrite and can be unticked. One the document answers elsewhere is listed
   unticked. The reader stays in charge at review time, where each change is kept or discarded.

## Risks

- **Wrong answers that look authoritative.** A balloon on the page reads as part of the document.
  The source line under every answer is the guard; an answer without a source says so. The guard
  is half of what was planned as long as an answer cannot cite the code.
- **Anchors drifting** when the document is rewritten between tour and reading. Handled by the
  fallbacks above, and by ending the tour when the document changes.
- **Cost.** Checking a document against the code on every tour is a larger agent turn than
  today's tour. It could be opt-in ("Check against the code").
