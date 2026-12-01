# Trilium Task Planner

A weekly task board and in-note task tools for [Trilium Notes](https://triliumnotes.org/) (TriliumNext).

Write tasks as plain lines anywhere in your notes, such as `TODO reply to Alex @tomorrow #work`. The planner collects them into a Backlog plus day columns. The highlighter turns those lines into clickable, colour-coded tasks inside the notes themselves.

> **Credits.** This project is derived from the **Trilium weekly task planner by [Paulo van Breugel](https://github.com/ecodiv)**
> ([ecodiv/Trilium_scripts](https://github.com/ecodiv/Trilium_scripts), GPL-3.0). His planner builds on the
> [weekly planner](https://github.com/orgs/TriliumNext/discussions/9676) by [ricolandia](https://github.com/ricolandia),
> which was inspired by the [Task-hub](https://github.com/ZangXincz/TriliumNext-Task-Hub) by [ZangXincz](https://github.com/ZangXincz).
> The board layout, the drag-to-schedule model, the JSON state note and the task syntax all come from that work.
>
> This repository started from Paulo's git history. It has since diverged into a separate project: the planner's
> scheduling model now writes back to the notes, and an in-note highlighter has been added. It is **not** intended
> as a pull request upstream. For the original, use Paulo's repository. See [CHANGES.md](CHANGES.md) for what was changed.

## What's in here

| Path | What it is | Trilium note setup |
| --- | --- | --- |
| `planner/planner.jsx` | The weekly board (Preact/JSX render widget) | JSX code note, shown via a Render note with `~renderNote` → this note |
| `highlighter/task-highlighter.js` | In-note task chips, kind menu, date menu, toolbar count | JS frontend code note with `#run=frontendStartup` |
| `highlighter/task-highlighter.css` | Styles for the highlighter | CSS code note with `#appCss` |

## Task syntax

```
Syntax reference (not tasks):
PREFIX text @date #tag ~interval
```

- **Kinds:** `TODO`, `CHECK`, `DEFER`, `IDEA`, `TOREAD` and `EMAIL` are open tasks. `DONE` and `CANCELLED` are closed tasks.
- **Placement:** the prefix must start a paragraph or list item, followed by a space. Put one task per paragraph.
- **`@date`:** `@today`, `@tomorrow`, `@mon` … `@sun`, or `@2026-12-04`.
- **`#tags`** feed the planner's filter. A **`~7d` / `~2w`** token makes a task recurring.
- **Closed lines** are greyed out. CANCELLED lines are also struck through. Both get a close stamp: `✓ 2026-11-30` for DONE, `✕ 2026-11-30` for CANCELLED.
- **Whole notes** can be tasks too: label a note `#todo` or `#email`.

## Features

### Planner (board)
- Week / work-week / day views, Backlog with overdue markers, drag & drop, right-click "move to", progress bar, filters, recurrence, quick capture.
- **Real time.** The board updates by itself when tasks change anywhere: in this window, another window, through sync,
  from the highlighter or over the API. You don't need to press ⟳.
- **Clicking a card** opens its note in one side pane, reused across clicks. The task's line is scrolled into view and
  briefly flashes.
- **✓ marks done, ✕ cancels.** The ✕ needs two clicks within 3 s. Both rewrite the source line: DONE becomes grey, CANCELLED becomes grey and struck through, and each adds a close-date stamp.
- **Moving a card rewrites its `@date` in the note.** This applies to drag & drop, the right-click menu and dismissing an overdue badge. Dragging to Backlog removes the date. Because task ids embed the text, the planner re-keys its state, so order and progress carry over.

### Highlighter (inside notes)
- **Coloured task prefixes.** In read mode the prefix becomes a coloured chip. In edit mode the line gets a coloured left border.
- **Click a prefix → kind menu.** Switch between TODO, CHECK, DEFER, IDEA, TOREAD, EMAIL, DONE and CANCELLED, or open **📅 Schedule…**.
  - In **edit mode** the change goes through the editor and Ctrl+Z undoes it.
  - In **read-only mode** the saved note is rewritten. The line is found by position and its text is checked first.
- **Coloured `@date` tokens** (red = overdue, orange = today, blue = later). Click one to reschedule: Today, Tomorrow, the next weekdays, +1 week, a date picker, or remove the date. The coloring uses the CSS Highlight API, so the editor's DOM is never touched.
- **Planner state stays in step.** Every kind or date change updates the planner's `#plannerdata` too. A schedule survives a TODO → CHECK switch, and closed tasks leave no stale entries.
- **Toolbar count.** The Weekly Planner launcher shows `N today` and, when anything is late, a red `M overdue`. It uses the same rules as the board.

## Install

1. **Planner.** Create a JSX code note containing `planner/planner.jsx`. Create a Render note with a relation `~renderNote` pointing to it. Open the Render note: the `#plannerdata` and `#plannerConfig` notes are created automatically on first load.
2. **Highlighter.**
   - Create a JS frontend code note with `highlighter/task-highlighter.js` and add the label `#run=frontendStartup`.
   - Create a CSS code note with `highlighter/task-highlighter.css` and add the label `#appCss`.
   - Reload the frontend (Ctrl+R).
3. **Optional toolbar count.** Add a launcher to the launch bar that opens the planner's Render note, and give it the icon `bx bx-task`. The highlighter finds the launcher by that icon; change `LAUNCHER_ICON` in the script to use another icon.

Desktop apps that sync with a server need to sync before Ctrl+R picks up script changes.

## Notes and limits

- The close colour `#cfcfcf` is written into note HTML. Keep `DONE_COLOR` in the highlighter in sync with the planner's `#wp_color_done_text` label if you change it.
- Whole-note tasks (`#todo` / `#email`) keep their schedule only in `#plannerdata`. Their text is the note title, and a drag should not rename notes.
- Tested with TriliumNext 0.10x on desktop (Electron) and in the browser. The CSS Highlight API needs a Chromium-based or recent Firefox engine.

## License

GNU General Public License v3.0. See [LICENSE](LICENSE). The original planner is © Paulo van Breugel, and the modifications are © 2026 betrion. This project was developed with the help of AI (Claude).
