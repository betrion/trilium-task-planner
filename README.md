# 🗓️ Trilium Task Planner

**Your notes are already full of TODOs. This turns them into a weekly board.**

Write a task anywhere in [Trilium Notes](https://triliumnotes.org/) (TriliumNext), exactly where the thought happened:

```
Syntax reference (not a task):
TODO reply to Alex @tomorrow !1 #work
```

It shows up on a drag-and-drop weekly board. Drag the card to Thursday and the line in your note now says `@2026-12-03`.
Tick it off and the line turns grey with a little `✓` stamp. No database, no sync headaches, no second place where your
tasks secretly live: **the text in your notes is the whole truth.**

![Weekly board](docs/screenshots/board.png)

<sub>All tasks in these screenshots are made up. Nobody actually needs a photographer for the team page.</sub>

> [!NOTE]
> **🤖 Built with AI.** This project was written largely by an AI assistant (Anthropic's Claude), working with a human
> who described what he wanted, tested every change in his own Trilium and said "still buggy" a lot. The code has been used
> daily, but it hasn't had a traditional human code review. Read it before you trust it with anything important, and
> please open an issue if something breaks.

## ✨ What it does

**On the board**
- 📅 Week, work-week and day views, plus a **Backlog** that lists overdue tasks first (they keep nagging until you deal with them) and then the unplanned ones.
- 🖱️ **Drag a card to a day** and its `@date` is rewritten in your note. Drop it in the Backlog and the date is removed.
- 🔢 **Priorities** `!1` `!2` `!3` sort the cards within each day.
- 📊 **Progress** `[40%]`: click the bar on a card to step it up.
- 🔁 **Recurring tasks** `~1w`: ticking one off moves it to the next occurrence instead of closing it.
- ⚡ **Real time.** Edit a task in a note, in another window or through sync, and the board updates by itself.
- 👀 **Click a card** to open its note in a side pane, scrolled to the task, which briefly glows so you can find it.

**Inside your notes** (the highlighter)

| | |
| --- | --- |
| ![Highlighted task lines](docs/screenshots/note.png) | Task words become coloured chips. Dates turn **red** when overdue, **orange** today and **blue** later. Hover any token for a plain-English tooltip ("75% complete", "Repeats every week"). |
| ![Kind menu](docs/screenshots/kind-menu.png) | **Click the TODO word** to change the task's kind, close it, or schedule it. This works in read-only mode too. |
| ![Date menu](docs/screenshots/date-menu.png) | **Click a date** to reschedule: today, tomorrow, next Friday, +1 week, or any date. |
| ![Card context menu](docs/screenshots/menu.png) | **Right-click a card** on the board to move it or set its priority. |
| ![Toolbar count](docs/screenshots/toolbar-count.png) | A toolbar launcher shows how many tasks are due today and how many are overdue. |

## ✍️ Writing tasks

```
Syntax reference (not tasks):
PREFIX  text  @date  !priority  [progress%]  #tag  ~interval
```

| Prefix | For |
| --- | --- |
| `TODO` | things to do |
| `CHECK` | things to verify |
| `DEFER` | not now, later |
| `IDEA` | shower thoughts |
| `TOREAD` | the reading pile |
| `EMAIL` | replies you owe someone |
| `DONE` / `CANCELLED` | closed (greyed out; cancelled lines are also struck through) |

- The prefix starts a paragraph or list item. **One task per paragraph.**
- `@today`, `@tomorrow`, `@fri` or `@2026-12-04`. Type a relative one in edit mode, press space, and it becomes a real date.
- `#tags` feed the board's filter. `~3d` or `~2w` makes the task repeat.
- A whole note can be a task too: give it a `#todo` label (`#todo=2026-12-04 !1`).

## 📦 Install

### The easy way

1. Grab `trilium-task-planner-X.Y.Z.zip` from [**Releases**](../../releases).
2. In Trilium, right-click any note → **Import into note** → pick the zip.
3. With *Safe import* on (the default), Trilium disables two attributes for safety. Rename them back:
   `~disabled:renderNote` → `~renderNote` on **Weekly Planner**, and `#disabled:run` → `#run` on **Task highlighter**.
   Alternatively, untick *Safe import* when importing.
4. Press **Ctrl+R** and open **Weekly Planner**. 🎉

Optional: add a launcher to the launch bar that opens *Weekly Planner*, with the icon `bx bx-task`, to get the today/overdue counter.

**Upgrading?** Don't import a second copy, because two highlighters would fight. Paste the new files over your existing code notes instead.

### The manual way

| File | Make it a… |
| --- | --- |
| `planner/planner.jsx` | JSX code note, shown through a Render note with `~renderNote` → this note |
| `highlighter/task-highlighter.js` | JS frontend code note with `#run=frontendStartup` |
| `highlighter/task-highlighter.css` | CSS code note with `#appCss` |

Then press Ctrl+R. Desktop apps that sync with a server need to sync first.

**Coming from Paulo's original planner** (with a `#plannerdata` note)? The planner shows a banner that previews the
migration. It writes your stored dates into the task lines and archives the old notes. Nothing is deleted.

## ⚙️ Settings

These live on the planner's JSX code note:

- **Which notes to scan:** the ⚙ button (stored as `#plannerScopeMode` and `~plannerScope` relations).
- **Colours and sizes:** `#wp_*` labels, e.g. `#wp_todo=#ed7a2a`, `#wp_backlog_width=320`, `#wp_scan_archived=false`.
- View mode, filters and Backlog width are remembered per device.

## 🐛 Known quirks

- Priorities are a bit loose: typing `!1` by hand doesn't always move the card up, and several cards can share `!1`.
- The date tooltip can linger on top of the date menu.
- The done/cancelled grey (`#cfcfcf`) is written into note HTML. If you change `#wp_color_done_text`, change `DONE_COLOR` in the highlighter too.
- Needs the CSS Custom Highlight API (any recent Chromium; recent Firefox). Tested on TriliumNext 0.10x, desktop and browser.

## 🙏 Credits

This started as a fork of the **Trilium weekly task planner by [Paulo van Breugel](https://github.com/ecodiv)**
([ecodiv/Trilium_scripts](https://github.com/ecodiv/Trilium_scripts)). His planner builds on the
[weekly planner](https://github.com/orgs/TriliumNext/discussions/9676) by [ricolandia](https://github.com/ricolandia),
which was inspired by [Task-hub](https://github.com/ZangXincz/TriliumNext-Task-Hub) by [ZangXincz](https://github.com/ZangXincz).
The board layout, drag & drop and the original task syntax come from their work.

Since then it has grown into its own thing: no planner state at all (everything lives in the task lines), plus the
in-note highlighter. It isn't meant to be merged upstream; for the original, see Paulo's repository.
[CHANGES.md](CHANGES.md) lists everything that was changed.

## 📄 License

[GPL-3.0](LICENSE). The original planner is © Paulo van Breugel; the modifications are © 2026 betrion, written with AI assistance (Claude by Anthropic).
