#!/usr/bin/env python3
"""Build a Trilium-importable zip of the Task Planner.

Usage: python3 build/package.py [version]   (default version: "dev")
Output: dist/trilium-task-planner-<version>.zip

The zip uses Trilium's native export format (formatVersion 2, as produced by
"Export → HTML in ZIP"), so it imports as a ready-wired subtree:

    Task Planner                 (text: short instructions)
    ├── Weekly Planner           (render note, ~renderNote → planner.jsx)
    │   └── planner.jsx          (JSX code)
    ├── Task highlighter         (frontend JS, #run=frontendStartup)
    └── Task highlighter CSS     (CSS, #appCss)
"""
import html
import json
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION = (sys.argv[1] if len(sys.argv) > 1 else "dev").lstrip("v") or "dev"
REPO_URL = "https://github.com/betrion/trilium-task-planner"


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


def attr(type_, name, value="", pos=10):
    return {"type": type_, "name": name, "value": value, "isInheritable": False, "position": pos}


# Fixed ids: Trilium remaps them on import, they only need to be unique here
# and consistent so the ~renderNote relation resolves.
ID_ROOT, ID_RENDER, ID_JSX, ID_JS, ID_CSS = "tpRoot000001", "tpRender0001", "tpPlanner001", "tpHighlite01", "tpHiliteCss1"

INTRO = f"""<h2>Task Planner {html.escape(VERSION)}</h2>
<p>A weekly task board and in-note task tools. Source and docs: <a href="{REPO_URL}">{REPO_URL}</a></p>
<h3>After importing</h3>
<ol>
<li>If you imported with <strong>Safe import</strong> on (the default), two attributes arrive disabled. In the
attribute bar, rename <code>~disabled:renderNote</code> on <em>Weekly Planner</em> to <code>~renderNote</code>, and
both <code>#disabled:run</code> labels on <em>Task highlighter</em> to <code>#run</code> (one is for desktop, one for the mobile frontend). (Or untick Safe import when importing.)</li>
<li>Reload the frontend (Ctrl+R). Desktop apps that sync with a server need to sync first.</li>
<li>Open <em>Weekly Planner</em>. Optionally add a launcher to the launch bar with the icon <code>bx bx-task</code> that opens it; the
highlighter shows a “N today / M overdue” count on that launcher.</li>
</ol>
<h3>Writing tasks</h3>
<p>Anywhere in a text note, one task per paragraph:</p>
<pre><code>TODO reply to Alex @2026-12-04 !1 [40%] #work ~1w</code></pre>
<p>Kinds: TODO, CHECK, DEFER, IDEA, TOREAD, EMAIL (open), DONE, CANCELLED (closed). <code>@date</code> plans it, <code>!1</code>–<code>!3</code> sets priority,
<code>[n%]</code> progress, <code>#tag</code> filters, <code>~7d</code>/<code>~2w</code> recurrence.</p>
<p>Upgrading: replace the contents of the three code notes with the new versions instead of importing a second copy;
two copies of the highlighter would both run.</p>
"""


def build():
    files = {
        "Task Planner.html": f'<html><head><meta charset="utf-8"><title>Task Planner</title></head><body>{INTRO}</body></html>',
        "Task Planner/Weekly Planner/planner.jsx": read("planner/planner.jsx"),
        "Task Planner/Task highlighter.js": read("highlighter/task-highlighter.js"),
        "Task Planner/Task highlighter CSS.css": read("highlighter/task-highlighter.css"),
    }

    meta = {
        "formatVersion": 2,
        "appVersion": "0.108.0",
        "files": [{
            "isClone": False, "noteId": ID_ROOT, "notePath": [ID_ROOT], "title": "Task Planner",
            "notePosition": 10, "prefix": None, "isExpanded": True, "type": "text", "mime": "text/html",
            "attributes": [attr("label", "iconClass", "bx bx-task", 10)],
            "format": "html", "dataFileName": "Task Planner.html", "attachments": [],
            "dirFileName": "Task Planner",
            "children": [
                {
                    "isClone": False, "noteId": ID_RENDER, "notePath": [ID_ROOT, ID_RENDER], "title": "Weekly Planner",
                    "notePosition": 10, "prefix": None, "isExpanded": False, "type": "render", "mime": "",
                    "attributes": [attr("relation", "renderNote", ID_JSX, 10), attr("label", "iconClass", "bx bx-calendar-week", 20)],
                    "attachments": [], "dirFileName": "Weekly Planner",
                    "children": [{
                        "isClone": False, "noteId": ID_JSX, "notePath": [ID_ROOT, ID_RENDER, ID_JSX], "title": "planner.jsx",
                        "notePosition": 10, "prefix": None, "isExpanded": False, "type": "code", "mime": "text/jsx",
                        "attributes": [], "dataFileName": "planner.jsx", "attachments": [],
                    }],
                },
                {
                    "isClone": False, "noteId": ID_JS, "notePath": [ID_ROOT, ID_JS], "title": "Task highlighter",
                    "notePosition": 20, "prefix": None, "isExpanded": False, "type": "code",
                    "mime": "application/javascript;env=frontend",
                    "attributes": [attr("label", "run", "frontendStartup", 10), attr("label", "run", "mobileStartup", 20)],
                    "dataFileName": "Task highlighter.js", "attachments": [],
                },
                {
                    "isClone": False, "noteId": ID_CSS, "notePath": [ID_ROOT, ID_CSS], "title": "Task highlighter CSS",
                    "notePosition": 30, "prefix": None, "isExpanded": False, "type": "code", "mime": "text/css",
                    "attributes": [attr("label", "appCss", "", 10)],
                    "dataFileName": "Task highlighter CSS.css", "attachments": [],
                },
            ],
        }],
    }

    os.makedirs(os.path.join(ROOT, "dist"), exist_ok=True)
    out = os.path.join(ROOT, "dist", f"trilium-task-planner-{VERSION}.zip")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("!!!meta.json", json.dumps(meta, indent=2, ensure_ascii=False))
        # Directory entries first, like Trilium's own export: notes without a
        # data file (the render note) are created from their directory entry.
        for d in ("Task Planner/", "Task Planner/Weekly Planner/"):
            z.writestr(zipfile.ZipInfo(d), "")
        for name, content in files.items():
            z.writestr(name, content)
    print(out)


if __name__ == "__main__":
    build()
