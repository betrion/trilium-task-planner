# Trilium Task Planner

A weekly task board and in-note task tools for [Trilium Notes](https://triliumnotes.org/) (TriliumNext).

Write tasks as plain lines anywhere in your notes, such as `TODO reply to Alex @tomorrow !1 #work`. The planner collects them into a Backlog plus day columns. The highlighter turns those lines into clickable, colour-coded tasks inside the notes themselves.

> **Credits.** This project is derived from the **Trilium weekly task planner by [Paulo van Breugel](https://github.com/ecodiv)**
> ([ecodiv/Trilium_scripts](https://github.com/ecodiv/Trilium_scripts), GPL-3.0). His planner builds on the
> [weekly planner](https://github.com/orgs/TriliumNext/discussions/9676) by [ricolandia](https://github.com/ricolandia),
> which was inspired by the [Task-hub](https://github.com/ZangXincz/TriliumNext-Task-Hub) by [ZangXincz](https://github.com/ZangXincz).
> The board layout, drag & drop and the basic task syntax come from that work.
>
> This repository started from Paulo's git history. It has since diverged into a separate project: the planner keeps
> no state of its own (everything is written into the task lines), and an in-note highlighter has been added. It is **not** intended
> as a pull request upstream. For the original, use Paulo's repository. See [CHANGES.md](CHANGES.md) for what was changed.

![Weekly board](docs/screenshots/board.png)

*The weekly board. Backlog lists overdue tasks first, then unplanned ones. Badges show priority (`!1`, `!2`), recurrence (↻) and a progress bar along the card's bottom edge. (All tasks in these screenshots are made up.)*

| In-note highlighter | Reschedule from a date |
| --- | --- |
| ![Highlighted task lines](docs/screenshots/note.png) | ![Date menu](docs/screenshots/date-menu.png) |
| Prefix chips; `@date` in red (overdue), orange (today) or blue (later); `!n`, `[n%]` and `~interval` tokens; hover tooltips. DONE and CANCELLED lines carry a close stamp. | Click any `@date` to move it. The line is rewritten and the board follows within a second. |

| Change a task's kind | Card menu | Toolbar count |
| --- | --- | --- |
| ![Kind menu](docs/screenshots/kind-menu.png) | ![Card context menu](docs/screenshots/menu.png) | ![Toolbar count](docs/screenshots/toolbar-count.png) |
| Click the prefix word, in edit or read-only mode. | Right-click a card to move it or set its priority. | Today and overdue counts on the launcher. |

## What's in here

| Path | What it is | Trilium note setup |
| --- | --- | --- |
| `planner/planner.jsx` | The weekly board (Preact/JSX render widget) | JSX code note, shown via a Render note with `~renderNote` → this note |
| `highlighter/task-highlighter.js` | In-note task chips, kind menu, date menu, toolbar count | JS frontend code note with `#run=frontendStartup` |
| `highlighter/task-highlighter.css` | Styles for the highlighter | CSS code note with `#appCss` |

## Task syntax

```
Syntax reference (not tasks):
PREFIX text @date !priority [progress%] #tag ~interval
```

- **Kinds:** `TODO`, `CHECK`, `DEFER`, `IDEA`, `TOREAD` and `EMAIL` are open tasks. `DONE` and `CANCELLED` are closed tasks.
- **Placement:** the prefix must start a paragraph or list item, followed by a space. Put one task per paragraph.
- **`@date`:** `@today`, `@tomorrow`, `@mon` … `@sun`, or `@2026-12-04`. Typed in edit mode, the relative forms turn into an ISO date when you press space.
- **`!1` / `!2` / `!3`:** priority (1 = highest). Sorts cards within a day; no priority sorts last.
- **`[40%]`:** progress. Only written when you use the progress control on a card.
- **`#tags`** feed the planner's filter. A **`~7d` / `~2w`** token makes a task recurring.
- **Closed lines** are greyed out. CANCELLED lines are also struck through. Both get a close stamp: `✓ 2026-11-30` for DONE, `✕ 2026-11-30` for CANCELLED.
- **Whole notes** can be tasks too: label a note `#todo` or `#email`. The same tokens go in the label value, e.g. `#todo=2026-12-04 !1`.

**The text is the only source of truth.** The planner stores nothing about tasks anywhere else, so editing a line by
hand, through sync or through the API is always reflected on the board.

## Features

### Planner (board)
- Week / work-week / day views, Backlog (overdue first, then unplanned), drag & drop, right-click menu (move, priority), progress, filters, recurrence, quick capture.
- **Real time.** The board updates by itself when tasks change anywhere: in this window, another window, through sync,
  from the highlighter or over the API. You don't need to press ⟳.
- **Clicking a card** opens its note in one side pane, reused across clicks. The task's line is scrolled into view and
  briefly flashes.
- **✓ marks done, ✕ cancels.** The ✕ needs two clicks within 3 s. Both rewrite the source line: DONE becomes grey, CANCELLED becomes grey and struck through, and each adds a close-date stamp.
- **Moving a card rewrites its tokens in the note.** Dropping it on a day sets `@date`; dropping it on Backlog removes it.
  Where it lands in the column sets its priority: top → `!1`, under a card → that card's priority. The right-click menu,
  dismissing an overdue badge and the progress control write the same way.
- **✓ on a recurring task** moves its `@date` to the next occurrence and clears its progress.
- **"Clear this week"** sends every task on the visible days back to the Backlog by removing their `@date`, after a
  confirmation that says how many lines will change.

### Highlighter (inside notes)
- **Coloured task prefixes.** In read mode the prefix becomes a coloured chip. In edit mode the line gets a coloured left border.
- **Click a prefix → kind menu.** Switch between TODO, CHECK, DEFER, IDEA, TOREAD, EMAIL, DONE and CANCELLED, or open **📅 Schedule…**.
  - In **edit mode** the change goes through the editor and Ctrl+Z undoes it.
  - In **read-only mode** the saved note is rewritten. The line is found by position and its text is checked first.
- **Coloured `@date` tokens** (red = overdue, orange = today, blue = later). Click one to reschedule: Today, Tomorrow, the next weekdays, +1 week, a date picker, or remove the date. The coloring uses the CSS Highlight API, so the editor's DOM is never touched.
- **Coloured `!n`, `[n%]` and `~interval` tokens**, and **hover tooltips** on all tokens in both modes
  ("Priority 1 (highest)", "40% complete", "Repeats every week", "Due Fri 4 Dec · tomorrow").
- **Toolbar count.** The Weekly Planner launcher shows `N today` and, when anything is late, a red `M overdue`. It uses the same rules as the board.

## Install

### From a release (easiest)

Download `trilium-task-planner-X.Y.Z.zip` from [Releases](../../releases). In Trilium, right-click the note you want it under → **Import into note** → pick the zip. It creates a ready-wired *Task Planner* subtree (planner render note, planner.jsx, highlighter JS and CSS).

With *Safe import* on (the default), two attributes arrive disabled: rename `~disabled:renderNote` → `~renderNote` on *Weekly Planner* and `#disabled:run` → `#run` on *Task highlighter*. Or untick *Safe import* when importing. Then press Ctrl+R.

To upgrade, don't import a second copy (two highlighters would both run). Paste the new files over your existing code notes.

### By hand

1. **Planner.** Create a JSX code note containing `planner/planner.jsx`. Create a Render note with a relation `~renderNote` pointing to it. Open the Render note. The planner marks its code note `#taskPlanner`; settings are stored there as labels (see below).
2. **Highlighter.**
   - Create a JS frontend code note with `highlighter/task-highlighter.js` and add the label `#run=frontendStartup`.
   - Create a CSS code note with `highlighter/task-highlighter.css` and add the label `#appCss`.
   - Reload the frontend (Ctrl+R).
3. **Optional toolbar count.** Add a launcher to the launch bar that opens the planner's Render note, and give it the icon `bx bx-task`. The highlighter finds the launcher by that icon; change `LAUNCHER_ICON` in the script to use another icon.

**Upgrading from a version with a `#plannerdata` state note:** the planner shows a banner with a preview of what it
will write. Migrate puts the stored dates into the task lines, moves the settings, and archives the old notes as
"(retired)". Nothing is deleted.

Desktop apps that sync with a server need to sync before Ctrl+R picks up script changes.

## Settings

All on the planner's JSX code note (`#taskPlanner`):

- `#plannerScopeMode=exclude|include` plus `~plannerScope` relations to the subtrees to skip or scan. The ⚙ button edits these.
- `#wp_*` labels override colours and sizes, e.g. `#wp_color_done_text`, `#wp_backlog_width`, `#wp_scan_archived`.
- View mode, filters and Backlog width are remembered per device (localStorage).

## Notes and limits

- The close colour `#cfcfcf` is written into note HTML. Keep `DONE_COLOR` in the highlighter in sync with the planner's `#wp_color_done_text` label if you change it.
- Whole-note tasks (`#todo` / `#email`) keep their tokens in the label value, since their text is the note title and a drag should not rename notes.
- A task line is only rewritten if it still matches what the board read. If it changed in the meantime, the board resyncs instead of guessing.
- Tested with TriliumNext 0.10x on desktop (Electron) and in the browser. The CSS Highlight API needs a Chromium-based or recent Firefox engine.

## Releases

Pushing a tag `v*` runs `.github/workflows/release.yml`: `build/package.py` builds the import zip in Trilium's own export format (`!!!meta.json`, format 2), checks it, and attaches it to a GitHub release. Pushes to `main` build the same zip as a workflow artifact. Build it locally with `python3 build/package.py v1.2.3` (output in `dist/`).

## License

GNU General Public License v3.0. See [LICENSE](LICENSE). The original planner is © Paulo van Breugel, and the modifications are © 2026 betrion. This project was developed with the help of AI (Claude).
