# Trilium Task Planner

A weekly task board and in-note task tools for [Trilium Notes](https://triliumnotes.org/) (TriliumNext).

> Based on the **Trilium weekly task planner by [Paulo van Breugel](https://github.com/ecodiv)**
> ([ecodiv/Trilium_scripts](https://github.com/ecodiv/Trilium_scripts)), which builds on the
> [weekly planner](https://github.com/orgs/TriliumNext/discussions/9676) by [ricolandia](https://github.com/ricolandia)
> and [Task-hub](https://github.com/ZangXincz/TriliumNext-Task-Hub) by [ZangXincz](https://github.com/ZangXincz).
> See [Credits](#credits).

Tasks are plain lines in your notes, for example `TODO reply to Alex @tomorrow !1 #work`. The planner collects them
into a Backlog and day columns. Moving, prioritising or closing a card rewrites the line in the note, so the note text
is the only place the task is stored.

![Weekly board](docs/screenshots/board.png)

<sub>All tasks in these screenshots are made up.</sub>

> [!NOTE]
> **Built with AI.** Most of the code was written by an AI assistant (Claude by Anthropic) and tested by hand in daily
> use. It has not had a traditional code review, so read it before relying on it, and please open an issue if something breaks.

## Features

**Board**
- Week, work-week and day views, and a **Backlog** with overdue tasks first, then unplanned ones.
- **Drag a card to a day** to rewrite its `@date` in the note. Dropping it on the Backlog removes the date.
- **Priorities** `!1` `!2` `!3` sort the cards within each day.
- **Progress** `[40%]`, set by clicking the bar on a card.
- **Recurring tasks** `~1w`: marking one done moves it to the next occurrence.
- **Real time**: changes made in notes, other windows or through sync appear without a refresh.
- **Clicking a card** opens its note in a side pane and highlights the task line.

**Highlighter (inside notes)**

| | |
| --- | --- |
| ![Highlighted task lines](docs/screenshots/note.png) | Task prefixes become coloured chips. Dates are red when overdue, orange for today and blue for later. Tokens show a tooltip on hover. |
| ![Kind menu](docs/screenshots/kind-menu.png) | Click the prefix to change the kind, close the task or schedule it. Works in edit and read-only mode. |
| ![Date menu](docs/screenshots/date-menu.png) | Click a date to reschedule it. |
| ![Card context menu](docs/screenshots/menu.png) | Right-click a card to move it or set its priority. |
| ![Toolbar count](docs/screenshots/toolbar-count.png) | A launcher in the toolbar shows today and overdue counts. |

## Task syntax

```
Syntax reference (not tasks):
PREFIX  text  @date  !priority  [progress%]  #tag  ~interval
```

| Prefix | For |
| --- | --- |
| `TODO` | task |
| `CHECK` | something to verify |
| `DEFER` | follow up later |
| `IDEA` | idea |
| `TOREAD` | reading list |
| `EMAIL` | email to answer |
| `DONE` / `CANCELLED` | closed (greyed out; cancelled lines are also struck through) |

- The prefix starts a paragraph or list item. **One task per paragraph.**
- `@today`, `@tomorrow`, `@fri` or `@2026-12-04`. Relative dates typed in edit mode are converted to ISO dates.
- `#tags` feed the board's filter. `~3d` or `~2w` makes the task repeat.
- A whole note can be a task too: give it a `#todo` label (`#todo=2026-12-04 !1`).

## Install

### From a release

1. Download `trilium-task-planner-X.Y.Z.zip` from [Releases](../../releases).
2. In Trilium, right-click any note → **Import into note** → pick the zip.
3. With *Safe import* on (the default), Trilium disables two attributes for safety. Rename them back:
   `~disabled:renderNote` → `~renderNote` on **Weekly Planner**, and both `#disabled:run` labels → `#run` on **Task highlighter** (`frontendStartup` for desktop, `mobileStartup` for Trilium's mobile frontend).
   Alternatively, untick *Safe import* when importing.
4. Press **Ctrl+R** and open **Weekly Planner**.

Optional: add a launcher to the launch bar that opens *Weekly Planner*, with the icon `bx bx-task`, to get the today/overdue counter.

**Upgrading:** don't import a second copy (two highlighters would both run). Paste the new files over your existing code notes.

### Manually

| File | Trilium note |
| --- | --- |
| `planner/planner.jsx` | JSX code note, shown through a Render note with `~renderNote` → this note |
| `highlighter/task-highlighter.js` | JS frontend code note with `#run=frontendStartup` and `#run=mobileStartup` (two labels) |
| `highlighter/task-highlighter.css` | CSS code note with `#appCss` |

Then press Ctrl+R. Desktop apps that sync with a server need to sync first.

**Coming from Paulo's original planner** (with a `#plannerdata` note)? The planner shows a banner that previews the
migration. It writes your stored dates into the task lines and archives the old notes. Nothing is deleted.

## Settings

These live on the planner's JSX code note:

- **Which notes to scan:** the ⚙ button (stored as `#plannerScopeMode` and `~plannerScope` relations).
- **Colours and sizes:** `#wp_*` labels, e.g. `#wp_todo=#ed7a2a`, `#wp_backlog_width=320`, `#wp_scan_archived=false`.
- View mode, filters and Backlog width are remembered per device.

## Known issues

- Typing `!1` by hand doesn't always move the card up, and several cards can share the same priority.
- The date tooltip can stay visible over the date menu.
- The done/cancelled grey (`#cfcfcf`) is written into note HTML. If you change `#wp_color_done_text`, change `DONE_COLOR` in the highlighter too.
- Needs the CSS Custom Highlight API (any recent Chromium; recent Firefox). Tested on TriliumNext 0.10x, desktop and browser.

## Credits

This project started from the **Trilium weekly task planner by [Paulo van Breugel](https://github.com/ecodiv)**
([ecodiv/Trilium_scripts](https://github.com/ecodiv/Trilium_scripts)). His planner builds on the
[weekly planner](https://github.com/orgs/TriliumNext/discussions/9676) by [ricolandia](https://github.com/ricolandia),
which was inspired by [Task-hub](https://github.com/ZangXincz/TriliumNext-Task-Hub) by [ZangXincz](https://github.com/ZangXincz).
The board layout, drag & drop and the original task syntax come from their work.

It has since diverged into a separate project: the planner keeps no state of its own, and an in-note highlighter was
added. It isn't meant to be merged upstream; for the original, see Paulo's repository.
[CHANGES.md](CHANGES.md) lists everything that was changed.

## License

[GPL-3.0](LICENSE). The original planner is © Paulo van Breugel; the modifications are © 2026 betrion, written with AI assistance (Claude by Anthropic).
