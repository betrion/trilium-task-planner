# Changes from the original

This repository's history begins with Paulo van Breugel's
[ecodiv/Trilium_scripts](https://github.com/ecodiv/Trilium_scripts) (GPL-3.0). The last upstream commit included
is `04f0612` (2026-11-14). Everything after that is a separate project by betrion. The upstream scripts that are
not part of this project (CV builder, EML/ICS import, knowledge debt, track hours, tagging, Thunderbird add-on)
were removed. Use the upstream repository for those.

The planner here is based on an earlier upstream version of `weeklyplanner/planner.jsx` (from before upstream added
`~tag` relation tasks). It was modified as follows (GPL-3.0 §5a notice):

## 2026-11-30 — betrion

### planner/planner.jsx
- **Cancel button (✕)** on every card, with a two-click confirm. It rewrites the source line as
  `<span style="color:#cfcfcf"><s>CANCELLED …</s></span>`, which is greyed out and struck through. `<s>` is used because it
  survives the editor in both read and edit mode. Cancelling a recurring task ends the recurrence. For whole-note tasks
  the label becomes `#todo=cancelled`, and cancelled note tasks are skipped by the scan.
- **Close-date stamps.** ✓ appends `✓ YYYY-MM-DD` and ✕ appends `✕ YYYY-MM-DD` to the closed line.
- **Moving a card rewrites the source `@date`.** This applies to drag & drop, the right-click move menu and dismissing an
  overdue badge.
  - The line's date token is replaced with the target day, or appended if the line has none. Moving to Backlog removes it.
  - Lines are located with the same index + text verification as mark-done. If the note has changed underneath, no
    rewrite happens and the planner reloads instead.
  - Because task ids embed the first 48 characters, the `#plannerdata` entry (date, column order, progress) is re-keyed
    to the new id.
  - This also fixes a case where a task dragged to Backlog jumped back to the date still written in its text.
- New theme label `#wp_color_cancel_btn` for the ✕ button colour.

### highlighter/ (new)
- `task-highlighter.js` / `.css`: an in-note companion to the planner. It provides prefix chips, edit-mode borders,
  EMAIL and CANCELLED styling, a click-the-prefix kind menu (edit and read-only mode), coloured and clickable `@date`
  tokens with a reschedule menu, close-date stamps, `#plannerdata` synchronisation, and a "N today · M overdue" count
  on the planner's toolbar launcher. See the README.

## 2026-11-30 (later) — betrion

### planner/planner.jsx — fix: ✓ sometimes also closed the card below
- Cause: the card was removed from the board *before* the note write. The card below slid up under the pointer,
  so the second click of a double-click, or a quick follow-up click, landed on its ✓. This bug was inherited from
  the original planner.
- A card being closed (✓/✕) now stays in its slot, faded and unclickable, until the write finishes. Only then is it
  removed.
- The second click of a double-click on ✓ is ignored, and ✓ clicks within 400 ms of the previous one are ignored too.
  This matters for recurring cards, which still move away immediately.
- Note writes (done, cancel, date rewrites) are queued so they never overlap.
- Follow-up: the column also re-flows after a close (cards slide up, or *down* when the column is scrolled to the
  bottom). So a later click, past the 400 ms window, could still hit whatever card had moved under a stationary mouse.
  Now, after a card leaves its slot, clicks on cards (✓, ✕ and opening the note) are ignored until the mouse really
  moves (more than 4 px; Chrome's synthetic re-layout mousemoves don't count). Touch and pen taps are unaffected.
  Reproduced and verified in the browser with a throwaway test note.

### planner/planner.jsx — one reusable note pane
- Clicking a card used to open a new split pane every time. Now the first click opens a split, and later clicks point
  that same split at the new note, as long as it's still open and in the planner's tab. If it was closed, a fresh one
  opens. Ctrl/Cmd/Shift/middle-click still opens a new tab.

## 2026-12-01 — betrion

### planner/planner.jsx
- **Real time.** The board listens to Trilium's `entitiesReloaded` event, so changes from this window, other windows,
  sync, the highlighter or the API show up without pressing ⟳.
  - A changed note that already has cards is re-fetched on its own, as is any changed note when the whole tree is in scope.
  - A changed note outside a narrowed scope, a `#todo`/`#email`/`#archived` label change, or a burst of more than 15 notes
    triggers one full rescan.
  - When something else writes to the `#plannerdata` note (for example the highlighter), the board takes that state on
    instead of overwriting it later. The board's own recent saves are recognised and ignored.
  - Changes are batched for 400 ms.
- **Flash the task line.** After a card opens its note in the side pane, the task's line is scrolled into view and
  outlined with a brief orange glow. The glow is a fixed overlay, so the note and the editor are never modified.
- A background re-fetch that adds or removes cards also counts as the cards shifting, so card clicks wait for real mouse
  movement (see the pointer guard above).

### highlighter/task-highlighter.js
- The toolbar count refreshes about 2 s after any note or attribute change, using the same event hook. Clearing overdue
  tasks in the planner, or changing tasks anywhere else, updates the badge.
- **"Clear this week / workweek / day" now follows the @date workflow.** Every task on the visible days goes back to the
  Backlog, and its `@date` is removed from the source line. Before, only the saved schedule was cleared, so the next scan
  re-pinned the tasks from their text. The confirmation says exactly what will happen ("Moves N tasks back to the
  Backlog and removes the @date from M task lines in your notes"). All lines are rewritten first and `#plannerdata` is
  cleaned once at the end, so a real-time re-fetch in between can't re-pin a line from its old date.
  Verified in the browser on a throwaway week (Jan 2027).

## 2026-12-01 (later) — betrion: text is the only source of truth

The `#plannerdata` state note and the `#plannerConfig` note are gone. Everything the planner knows about a task now
lives in the task's own line:

    TODO reply to Alex @2026-12-04 !1 [40%] #work ~1w

### planner/planner.jsx
- **Priority tokens `!1` / `!2` / `!3`** replace the stored column order. Cards in a column are sorted by priority
  (none last), then kind, then note, then text. Dragging a card sets its priority from where it lands: top of a column → `!1`,
  under a card → that card's priority, end of a column → the last card's priority. The right-click menu has a
  Priority row.
- **Progress token `[n%]`**, written only when the progress control is used (click cycles 25 → 50 → 75 → 0 %, 0 removes it).
- Moving a card, setting priority or progress, completing a recurring task (next date, progress cleared), dismissing an
  overdue badge and "Clear this week" all rewrite these tokens in the line (`rewriteTaskTokens`). A line that changed
  underneath is never guessed at: the board resyncs instead. Whole-note tasks keep the same tokens in the label value
  (`#todo=2026-12-04 !1 1w`).
- Moves show at once (optimistic) and are confirmed by re-reading the note.
- **Settings move to the planner's code note**, which is marked `#taskPlanner`: theme `#wp_*` labels,
  `#plannerScopeMode` and `~plannerScope` relations. View mode, filters and Backlog width are per-device (localStorage).
- **One-time migration.** If an old `#plannerdata` / `#plannerConfig` note is found, a banner shows exactly which
  lines would get a date written into them and which stale entries would be dropped. Migrate writes the dates, copies
  the settings and scope, and archives the two old notes as "(retired)" (not deleted).
- Removed: the "compact" button, state re-keying and the state-note adoption logic.
- Real time also picks up newly created, moved and deleted notes (they only appear as branch changes in Trilium's
  event); in a narrowed scope they trigger a full rescan.

### highlighter/
- No more `#plannerdata` synchronisation; kind and date changes only edit the line.
- `!1`–`!3`, `[n%]` and `~interval` tokens are coloured, alongside `@date`.
- **Hover tooltips** in read and edit mode: "Priority 1 (highest)", "40% complete", "Repeats every week",
  "Due Fri 4 Dec · overdue by 3 days — click to reschedule", and so on.
- Typing `@today`, `@tomorrow` or `@mon` … `@sun` followed by a space in edit mode converts it to an ISO date.
- The toolbar count takes its scope from the `#taskPlanner` note and also refreshes on created or deleted notes.

## v1.1.0 (2026-12-03): phones

- **Phone layout** (below 700 px): a tab strip with the Backlog and each day of the week (dates, counts, today
  highlighted, overdue count on the Backlog tab) and one full-width column. Cards get a ⋯ button that opens the
  move/priority menu, since touch screens have no drag or right-click. Larger ✕ / ✓ / ⋯ buttons, a compact header,
  and bottom padding so Trilium's floating mobile toolbar doesn't cover the last card.
- **Highlighter on Trilium's mobile frontend:** the script now also carries `#run=mobileStartup` (Trilium runs
  `frontendStartup` scripts on desktop only). The release zip includes both labels.
