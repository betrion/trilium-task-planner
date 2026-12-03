/*
 * Trilium Task Planner — https://github.com/betrion/trilium-task-planner
 * Derived from the Trilium weekly task planner by Paulo van Breugel
 * (https://github.com/ecodiv/Trilium_scripts, GPL-3.0), which builds on
 * ricolandia's weekly planner, inspired by ZangXincz's Task-hub.
 * Modified 2026 by betrion — see CHANGES.md.
 * Licensed under the GNU General Public License v3.0 (see LICENSE).
 */

/**
 * Task Planner — TriliumNext (Preact)
 *
 * A weekly board (Backlog + day columns) built from line-prefixed tasks found
 * across all text notes. Recognised prefixes: TODO, IDEA, CHECK, TOREAD, DEFER
 * (case-sensitive, at the start of a line/block, followed by a space). See the
 * separate user manual for end-user features (@date, #tag, ~recurrence, etc.).
 *
 * ARCHITECTURE NOTES FOR MAINTAINERS
 *   - Runs as a render-note widget; `api` is Trilium's FrontendScriptApi.
 *   - TEXT IS THE ONLY SOURCE OF TRUTH. There is no planner state note: a
 *     task's day, priority and progress are tokens in its own line —
 *       TODO reply to Alex @2026-12-04 !1 [40%] #work ~1w
 *     Moving a card, setting priority/progress or completing a recurring task
 *     rewrites those tokens (rewriteTaskTokens). Whole-note tasks (#todo /
 *     #email labels) keep the same tokens in the label value
 *     (#todo=2026-12-04 !1 1w).
 *   - Card order within a column is a sort, not stored: priority (!1 first,
 *     none last), then kind, then note, then text.
 *   - Settings live on this planner's code note (api.startNote, marked
 *     #taskPlanner): theme/#wp_* labels, #plannerScopeMode and ~plannerScope
 *     relations. Per-device UI prefs (view mode, filters, Backlog width) live in
 *     localStorage.
 *   - Legacy #plannerdata / #plannerConfig notes (older versions) are detected
 *     on load; a banner offers a previewed one-time migration into the text.
 *   - All DB access goes through runOnBackend; those callbacks are serialised
 *     and run on the backend, so each must be SELF-CONTAINED (no closure over
 *     module-scope helpers). This is why some scan logic is intentionally
 *     duplicated between fetchAllTasks and fetchTasksForNote.
 *   - Mark-done rewrites the source line to a greyed DONE span; cancel (✕)
 *     rewrites it to a greyed, struck-through CANCELLED span (<s>, so
 *     CKEditor keeps the strikethrough in both read and edit mode). The colour
 *     (THEME_DEFAULTS.colorDoneText) is written into note content and so must
 *     stay a literal, never a CSS variable.
 *   - Task ids (note + kind + slug) are only React keys now; nothing is stored
 *     under them, so editing a line can't orphan anything.
 *   - Theme follows the active Trilium theme via CSS variables; every neutral
 *     token can be overridden by a #wp_* label on the planner note.
 */

import { useEffect, useRef, useState, useCallback, useMemo, Fragment } from "trilium:preact";
import { runOnBackend, runAsyncOnBackendWithManualTransactionHandling, activateNote } from "trilium:api";

/* ── CONSTANTS — kinds, colors, dimensions ─────────────────────── */

const KINDS = {
    TODO:   { label: 'TODO',   color: '#ed7a2a' },
    IDEA:   { label: 'IDEA',   color: '#348cbb' },
    CHECK:  { label: 'CHECK',  color: '#42ae2e' },
    TOREAD: { label: 'TOREAD', color: '#9d4edd' },
    DEFER:  { label: 'DEFER',  color: '#589393' },
    EMAIL:  { label: 'EMAIL',  color: '#c0392b' },
};
const KIND_KEYS = Object.keys(KINDS);
const KIND_RE_SOURCE = `(?:${KIND_KEYS.join('|')})`;

/* Trilium attribute labels that promote a note itself into a task.
   The note title becomes the task text; no inline line is involved. */
const ATTRIBUTE_TASK_LABELS = ['todo', 'email'];

/* CSS named colors we accept for a bare-word override. The browser knows many
   more, but an allowlist is safer than `^[a-z]+$` (which would pass arbitrary
   identifiers) and covers every keyword anyone realistically themes with. */
const CSS_NAMED_COLORS = new Set([
    'transparent', 'currentcolor', 'inherit', 'initial', 'unset',
    'black', 'silver', 'gray', 'grey', 'white', 'maroon', 'red', 'purple',
    'fuchsia', 'magenta', 'green', 'lime', 'olive', 'yellow', 'navy', 'blue',
    'teal', 'aqua', 'cyan', 'orange', 'gold', 'pink', 'brown', 'coral',
    'crimson', 'indigo', 'violet', 'salmon', 'tomato', 'turquoise', 'tan',
    'beige', 'ivory', 'khaki', 'lavender', 'plum', 'orchid', 'sienna',
    'chocolate', 'darkred', 'darkgreen', 'darkblue', 'darkgray', 'darkgrey',
    'lightgray', 'lightgrey', 'lightblue', 'lightgreen', 'slategray',
    'slategrey', 'steelblue', 'royalblue', 'skyblue', 'seagreen', 'forestgreen',
    'firebrick', 'goldenrod', 'dodgerblue', 'cornflowerblue', 'mediumblue',
    'midnightblue', 'rebeccapurple', 'hotpink', 'deeppink', 'limegreen',
]);

/* Whitelist a label-provided CSS color so a #wp_* override can't break out of
   the CSS value context (no ; { } < > " ' / etc.) and can't smuggle url()/
   expression() for exfiltration. Anything unrecognised falls back to default.
   Accepts: hex (3/4/6/8), an allowlisted named color, rgb/hsl(a)(...),
   var(--x[, #hex]). */
function safeCssColor(value, fallback) {
    const s = String(value == null ? '' : value).trim();
    if (/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return s;
    if (/^[a-zA-Z]+$/.test(s) && CSS_NAMED_COLORS.has(s.toLowerCase())) return s; // named color
    if (/^(?:rgb|rgba|hsl|hsla)\([0-9.,%/\s]+\)$/.test(s)) return s;
    if (/^var\(\s*--[\w-]+\s*(?:,\s*#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8}))?\s*\)$/.test(s)) return s;
    return fallback;
}

/* Stricter: colors written into source-note HTML attributes must be bare hex,
   so they can never break out of the style="" attribute. */
function safeHexColor(value, fallback) {
    const s = String(value == null ? '' : value).trim();
    return /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s) ? s : fallback;
}

/* Per-kind color overrides from #wp_* labels on the planner note (see header).
   Kind colors only ever reach Preact style objects, but validate anyway. */
function getKindColor(kind, overrides) {
    const fallback = KINDS[kind]?.color || '#666';
    if (overrides && overrides[kind]) return safeCssColor(overrides[kind], fallback);
    return fallback;
}

/* Neutral tokens default to Trilium's theme CSS variables (with a light-value
   fallback) and can be overridden per-install via #wp_* labels — see
   themeLabelMap in loadPlannerSettings. Accent tokens are fixed literals. */
const THEME_DEFAULTS = {
    bgRoot: 'var(--main-background-color, #fff)',           // root, header, buttons, inputs, dialogs
    bgPanel: 'var(--accented-background-color, #fafafa)',    // columns / panels
    bgTask: 'var(--more-accented-background-color, #f3f3f3)', // task cards
    bgHover: 'var(--hover-item-background-color, #eee)',     // button / row hover
    bgActive: 'var(--active-item-background-color, #444)',    // selected toggle segment
    textActive: 'var(--active-item-text-color, #fff)',         // text on selected segment
    text: 'var(--main-text-color, #333)',                // primary text
    textMuted: 'var(--muted-text-color, #666)',               // labels, subtitles, muted buttons
    border: 'var(--main-border-color, #d0d0d0)',           // borders / separators

    colorDoneText: '#cfcfcf',                          // grey written into source notes (must stay literal)
    colorDoneBtn: '#79a574',                          // mark-done button color
    colorCancelBtn: '#c0392b',                        // cancel (✕) button color
    colorDateTag: 'var(--muted-text-color, #a8a8a8)', // inline @date token color
    colorProgress: '#79a574',                          // progress-bar fill
};

/* Merge defaults with label overrides, validating each override against the
   CSS value context. colorDoneText is written into source-note HTML, so it
   gets the stricter hex-only check; everything else allows any safe CSS color.
   Unset keys keep their trusted literal default. */
function resolveTheme(overrides) {
    const o = overrides || {};
    const out = {};
    for (const key in THEME_DEFAULTS) {
        const fallback = THEME_DEFAULTS[key];
        if (!(key in o)) { out[key] = fallback; continue; }
        out[key] = key === 'colorDoneText'
            ? safeHexColor(o[key], fallback)
            : safeCssColor(o[key], fallback);
    }
    return out;
}

const BACKLOG_WIDTH_DEFAULT = 260;
const BACKLOG_WIDTH_MIN = 150;
const BACKLOG_WIDTH_MAX = 600;

/* Scan archived notes by default; override with #wp_scan_archived on the planner note. */
const SCAN_ARCHIVED_DEFAULT = true;

const WEEKDAY_ALIASES = {
    mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 0,
};

/* ── PARSING HELPERS — @date suffix and #tag extraction ────────── */

/* Timezone-safe local-date formatter.
   `d.toISOString()` converts to UTC, which silently shifts the date by ±1
   when the user's offset crosses midnight. Use local Y/M/D to get the
   actual calendar day the user sees. */
function toLocalIsoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/* Returns 'YYYY-MM-DD' | null for a token like 'today', 'mon', '2026-05-20' */
function tokenToIsoDate(token, baseDate) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(token)) return token;
    if (token === 'today') return toLocalIsoDate(baseDate);
    if (token === 'tomorrow') {
        const d = new Date(baseDate);
        d.setDate(baseDate.getDate() + 1);
        return toLocalIsoDate(d);
    }
    if (token in WEEKDAY_ALIASES) {
        const target = WEEKDAY_ALIASES[token];
        const now = baseDate.getDay();
        let delta = target - now;
        if (delta < 0) delta += 7;
        const d = new Date(baseDate);
        d.setDate(baseDate.getDate() + delta);
        return toLocalIsoDate(d);
    }
    return null;
}

/* Extracts @date and #tags from raw task text.
   Returns { isoDate, tags } where:
     isoDate = null or 'YYYY-MM-DD'
     tags    = string[] of lowercase tag names (without #)*/
function parseTaskMeta(rawText) {
    const tags = [];
    const tagRe = /#([a-zA-Z][\w-]*)/g;
    let m;
    while ((m = tagRe.exec(rawText)) !== null) tags.push(m[1].toLowerCase());

    // @date: anywhere in the text, surrounded by whitespace or ends.
    const dateMatch = rawText.match(/(^|\s)@(\S+)(?=\s|$)/);
    if (dateMatch) {
        const iso = tokenToIsoDate(dateMatch[2].toLowerCase(), todayBase());
        if (iso) return { isoDate: iso, tags };
    }
    return { isoDate: null, tags };
}

/* Inline recurrence token `~<n><unit>` (unit d|w), e.g. ~7d, ~2w. Same bounding
   rule as @date; only the first token on a line counts. Returns { token, n, unit }
   or null for a one-off. Weeks are n×7 days; for monthly cadence use weeks. */
function parseInterval(rawText) {
    const m = rawText.match(/(^|\s)~(\d+)([dw])(?=\s|$)/);
    if (!m) return null;
    const n = parseInt(m[2], 10);
    if (!Number.isFinite(n) || n < 1) return null;   // ~0d etc. is not recurring
    const unit = m[3];
    return { token: `${n}${unit}`, n, unit };
}

/* Advance an ISO date by an interval (w = n×7 days), in local time. */
function addIntervalToIso(iso, interval) {
    const [y, mo, d] = iso.split('-').map(Number);
    const date = new Date(y, mo - 1, d);   // local midnight, no UTC shift
    const days = interval.unit === 'w' ? interval.n * 7 : interval.n;
    date.setDate(date.getDate() + days);
    return toLocalIsoDate(date);
}

/* Next due date for a recurring task on completion. Steps along the task's
   own cadence grid (dueIso + k·interval) to the first slot after today, so an
   overdue task skips missed slots without piling up and never lands in the
   past. With no stored due date, the completion day anchors the grid. Always
   advances at least once. The guard caps a degenerate interval, not normal use. */
function nextRecurDate(dueIso, interval, todayIso) {
    let next = addIntervalToIso(dueIso || todayIso, interval);
    let guard = 0;
    while (next <= todayIso && guard++ < 10000) {
        next = addIntervalToIso(next, interval);
    }
    return next;
}

/* Human-readable cadence for the recurring glyph's tooltip, e.g.
   "Repeats every 7 days", "Repeats every week", "Repeats every 2 weeks". */
function recurCadenceLabel(interval) {
    const word = interval.unit === 'w' ? 'week' : 'day';
    return interval.n === 1
        ? `Repeats every ${word}`
        : `Repeats every ${interval.n} ${word}s`;
}

/* Priority token `!1` (highest) … `!3`. Returns 1|2|3 or null. */
function parsePriority(rawText) {
    const m = String(rawText || '').match(/(^|\s)!([1-3])(?=\s|$)/);
    return m ? parseInt(m[2], 10) : null;
}

/* Progress token `[40%]`. Returns 0..100 (0 = none). */
function parseProgress(rawText) {
    const m = String(rawText || '').match(/(^|\s)\[(\d{1,3})%\](?=\s|$)/);
    return m ? Math.max(0, Math.min(100, parseInt(m[2], 10))) : 0;
}

/* Replace relative @today/@tomorrow/@mon… tokens with fixed ISO dates, so a
   line written today still means the same day next week. */
function resolveRelativeDates(text) {
    return String(text).replace(
        /(^|\s)@(today|tomorrow|mon|tue|wed|thu|fri|sat|sun)(?=\s|$)/gi,
        (all, pre, tok) => {
            const iso = tokenToIsoDate(tok.toLowerCase(), todayBase());
            return iso ? `${pre}@${iso}` : all;
        });
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/* Hover text for a token (cards here; the in-note highlighter has the same). */
function describeToken(token) {
    const t = String(token || '');
    let m;
    if ((m = t.match(/^@(\S+)$/))) {
        const iso = tokenToIsoDate(m[1].toLowerCase(), todayBase());
        if (!iso) return null;
        const d = isoToLocalDate(iso);
        const diff = Math.round((d.getTime() - todayBase().getTime()) / 86400000);
        const when = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : diff === -1 ? 'yesterday'
            : diff > 0 ? `in ${diff} days` : `overdue by ${-diff} days`;
        return `Due ${DAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} · ${when}`;
    }
    if ((m = t.match(/^~(\d+)([dw])$/))) return recurCadenceLabel({ n: parseInt(m[1], 10), unit: m[2] });
    if ((m = t.match(/^!([1-3])$/))) return `Priority ${m[1]}${m[1] === '1' ? ' (highest)' : m[1] === '3' ? ' (lowest)' : ''}`;
    if ((m = t.match(/^\[(\d{1,3})%\]$/))) return `${m[1]}% complete`;
    if ((m = t.match(/^#(.+)$/))) return `Tag: ${m[1]}`;
    return null;
}

/* Sort order inside a column: priority (!1 first, none last), then kind,
   then source note, then text. Replaces the old stored per-column order. */
const KIND_SORT = ['EMAIL', 'TODO', 'CHECK', 'DEFER', 'IDEA', 'TOREAD'];
function sortTasks(tasks) {
    const kindRank = k => { const i = KIND_SORT.indexOf(k); return i === -1 ? 99 : i; };
    return tasks.slice().sort((a, b) =>
        (a.priority || 4) - (b.priority || 4)
        || kindRank(a.kind) - kindRank(b.kind)
        || String(a.noteTitle || '').localeCompare(String(b.noteTitle || ''))
        || String(a.text).localeCompare(String(b.text)));
}

/* ── BACKEND HELPERS ───────────────────────────────────────────── */

/* Planner settings, read from this planner's code note (api.startNote):
   #wp_* theme/kind-colour labels, #wp_backlog_width, #wp_scan_archived,
   #plannerScopeMode=include|exclude and ~plannerScope relations (subtrees).
   Also marks the note #taskPlanner (the in-note highlighter finds the scope
   through it) and reports any legacy #plannerdata / #plannerConfig notes. */
const DEFAULT_PLANNER_CONFIG = { mode: 'exclude', subtrees: [] };

async function loadPlannerSettings(plannerNoteId) {
    return await runAsyncOnBackendWithManualTransactionHandling(async (pid, defaultScanArchived) => {
        const note = pid ? api.getNote(pid) : null;
        if (note && !note.hasLabel('taskPlanner')) {
            await note.setLabel('taskPlanner', '');
        }
        const legacyState = api.getNoteWithLabel('plannerdata');
        const legacyConfig = api.getNoteWithLabel('plannerConfig');
        // During the transition, settings still on the legacy state note count.
        const sources = [note, legacyState].filter(Boolean);
        const labelStr = (name) => {
            for (const n of sources) {
                const v = n.getLabelValue(name);
                if (v != null && String(v).trim()) return String(v).trim();
            }
            return null;
        };

        let labelWidth = null;
        const widthLabel = labelStr('wp_backlog_width');
        if (widthLabel) {
            const n = parseInt(widthLabel, 10);
            if (!isNaN(n) && n > 0) labelWidth = n;
        }
        let scanArchived = defaultScanArchived;
        const scanLabel = labelStr('wp_scan_archived');
        if (scanLabel != null) {
            const v = scanLabel.toLowerCase();
            if (/^(false|no|0|off)$/.test(v)) scanArchived = false;
            else if (/^(true|yes|1|on)$/.test(v)) scanArchived = true;
        }
        const kindLabelMap = { TODO: 'wp_todo', IDEA: 'wp_idea', CHECK: 'wp_check', TOREAD: 'wp_toread', DEFER: 'wp_defer', EMAIL: 'wp_email' };
        const colorOverrides = {};
        for (const kind in kindLabelMap) {
            const val = labelStr(kindLabelMap[kind]);
            if (val) colorOverrides[kind] = val;
        }
        const themeLabelMap = {
            bgRoot: 'wp_bg_root', bgPanel: 'wp_bg_panel', bgTask: 'wp_bg_task', bgHover: 'wp_bg_hover',
            text: 'wp_color_text', textMuted: 'wp_color_muted', border: 'wp_border',
            colorDoneText: 'wp_color_done_text', colorDoneBtn: 'wp_color_done_btn',
            colorCancelBtn: 'wp_color_cancel_btn', colorDateTag: 'wp_color_date_tag',
            colorProgress: 'wp_color_progress',
        };
        const themeOverrides = {};
        for (const key in themeLabelMap) {
            const val = labelStr(themeLabelMap[key]);
            if (val) themeOverrides[key] = val;
        }

        // Scope: labels/relations on the planner note; legacy JSON as fallback.
        let config = { mode: 'exclude', subtrees: [] };
        const relTargets = note ? note.getRelations('plannerScope').map(r => r.value).filter(Boolean) : [];
        const modeLabel = note ? note.getLabelValue('plannerScopeMode') : null;
        if (modeLabel || relTargets.length) {
            config = {
                mode: modeLabel === 'include' ? 'include' : 'exclude',
                subtrees: relTargets.map(id => {
                    const t = api.getNote(id);
                    return { noteId: id, title: t ? t.title : id };
                }),
            };
        } else if (legacyConfig) {
            try {
                const parsed = JSON.parse(legacyConfig.getContent() || '{}');
                config = {
                    mode: parsed.mode === 'include' ? 'include' : 'exclude',
                    subtrees: Array.isArray(parsed.subtrees) ? parsed.subtrees : [],
                };
            } catch (_) { /* defaults */ }
        }

        return {
            labelWidth, colorOverrides, themeOverrides, scanArchived, config,
            legacyStateNoteId: legacyState ? legacyState.noteId : null,
            legacyConfigNoteId: legacyConfig ? legacyConfig.noteId : null,
        };
    }, [plannerNoteId, SCAN_ARCHIVED_DEFAULT]);
}

/* Save the scan scope onto the planner note: #plannerScopeMode label plus one
   ~plannerScope relation per subtree (old relations replaced). */
async function savePlannerScope(plannerNoteId, config) {
    const mode = config.mode === 'include' ? 'include' : 'exclude';
    const ids = (config.subtrees || []).map(s => s.noteId).filter(Boolean);
    return await runAsyncOnBackendWithManualTransactionHandling(async (pid, m, targetIds) => {
        const note = api.getNote(pid);
        if (!note) throw new Error('planner note not found');
        await note.setLabel('plannerScopeMode', m);
        for (const rel of note.getRelations('plannerScope')) {
            if (!targetIds.includes(rel.value)) await note.removeRelation('plannerScope', rel.value);
        }
        const existing = new Set(note.getRelations('plannerScope').map(r => r.value));
        for (const id of targetIds) {
            if (!existing.has(id) && api.getNote(id)) await note.addRelation('plannerScope', id);
        }
    }, [plannerNoteId, mode, ids]);
}

/* Per-device UI preferences (view mode, filters, Backlog width). */
const PREFS_KEY = 'trilium-task-planner:prefs';
function loadPrefs() {
    try { return JSON.parse(window.localStorage.getItem(PREFS_KEY) || '{}') || {}; }
    catch (_) { return {}; }
}
function savePrefs(patch) {
    try {
        const next = { ...loadPrefs(), ...patch };
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch (_) { /* storage unavailable: prefs just don't persist */ }
}

/* Legacy state (#plannerdata JSON + #plannerConfig JSON), for migration. */
async function loadLegacyState(stateNoteId) {
    return await runOnBackend((id) => {
        const n = id ? api.getNote(id) : null;
        if (!n) return null;
        try { return JSON.parse(n.getContent() || '{}'); } catch (_) { return {}; }
    }, [stateNoteId]);
}

/* Finish a migration: copy #wp_* labels from the legacy state note to the
   planner note, then retire the legacy notes (renamed, #archived, labels
   renamed so nothing finds them any more). Nothing is deleted. */
async function retireLegacyNotes(plannerNoteId, stateNoteId, configNoteId, config) {
    return await runAsyncOnBackendWithManualTransactionHandling(async (pid, sid, cid, m, targetIds) => {
        const planner = api.getNote(pid);
        const state = sid ? api.getNote(sid) : null;
        const cfg = cid ? api.getNote(cid) : null;
        if (planner && state) {
            for (const attr of state.getLabels()) {
                if (/^wp_/.test(attr.name) && !planner.hasLabel(attr.name)) {
                    await planner.setLabel(attr.name, attr.value);
                }
            }
        }
        if (planner) {
            await planner.setLabel('plannerScopeMode', m);
            const existing = new Set(planner.getRelations('plannerScope').map(r => r.value));
            for (const id of targetIds) {
                if (!existing.has(id) && api.getNote(id)) await planner.addRelation('plannerScope', id);
            }
        }
        for (const [n, label] of [[state, 'plannerdata'], [cfg, 'plannerConfig']]) {
            if (!n) continue;
            await n.removeLabel(label);
            await n.setLabel(label + 'Retired', '');
            await n.setLabel('archived', '');
            if (!/\(retired\)/.test(n.title)) n.title = `${n.title} (retired)`;
            await n.save();
        }
    }, [plannerNoteId, stateNoteId, configNoteId,
        config.mode === 'include' ? 'include' : 'exclude',
        (config.subtrees || []).map(x => x.noteId).filter(Boolean)]);
}

/* Parse Trilium tree drag payload from dataTransfer.
   Trilium sets text/plain to a JSON array:
     [{"noteId":"...","branchId":"...","title":"..."}, ...]
   Returns [] if anything goes wrong. */
function parseDragPayload(dt) {
    try {
        const txt = dt.getData('text/plain');
        if (!txt) return [];
        const parsed = JSON.parse(txt);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter(item => item && item.noteId)
            .map(item => ({
                noteId: String(item.noteId),
                title: String(item.title || item.noteId),
            }));
    } catch (_) {
        return [];
    }
}

/* Scan all text notes for prefixed lines.
   `config`        — { mode: 'include'|'exclude', subtrees: [{noteId,title}, ...] }
   `systemNoteIds` — noteIds to always skip (this JSX note + state + config) */
async function fetchAllTasks({
    scanArchived = SCAN_ARCHIVED_DEFAULT,
    config = DEFAULT_PLANNER_CONFIG,
    systemNoteIds = [],
} = {}) {
    const kindRe = KIND_RE_SOURCE;
    const cfgMode = config.mode === 'include' ? 'include' : 'exclude';
    const cfgSubtreeRoots = (config.subtrees || []).map(s => s.noteId).filter(Boolean);

    const groups = await runOnBackend((
        kindReSource, includeArchived,
        mode, subtreeRoots, sysNoteIds
    ) => {
        const findRe = new RegExp(
            `(^|>|<br\\s*/?>)\\s*(${kindReSource})\\s+([\\s\\S]*?)(?=</(?:p|li|div|h[1-6])>|<br\\s*/?>|$)`,
            'g'
        );
        const cleanText = s => s
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/\s+/g, ' ')
            .trim();

        /* Quote a JS array of strings into a SQL IN-list. */
        function sqlList(arr) {
            return arr.map(v => "'" + String(v).replace(/'/g, "''") + "'").join(',');
        }

        /* Walk the branches table from root noteIds to collect every
           descendant. Iterative BFS, bounded to 50 levels. */
        function expandSubtrees(rootIds) {
            const expanded = new Set();
            if (!rootIds || !rootIds.length) return expanded;
            let frontier = rootIds.filter(id => id);
            for (const id of frontier) expanded.add(id);
            for (let depth = 0; depth < 50 && frontier.length; depth++) {
                const list = sqlList(frontier);
                const children = api.sql.getRows(
                    `SELECT DISTINCT noteId FROM branches
                     WHERE parentNoteId IN (${list}) AND isDeleted = 0`
                );
                const newOnes = [];
                for (const r of children) {
                    if (!expanded.has(r.noteId)) {
                        expanded.add(r.noteId);
                        newOnes.push(r.noteId);
                    }
                }
                frontier = newOnes;
            }
            return expanded;
        }

        function scanContent(content) {
            const tasks = [];
            const indexByKind = {};
            let m;
            findRe.lastIndex = 0;
            while ((m = findRe.exec(content)) !== null) {
                const kind = m[2];
                const text = cleanText(m[3]);
                const idxForKind = (indexByKind[kind] = (indexByKind[kind] || 0) + 1) - 1;
                if (!text) continue;
                tasks.push({ kind, text, indexForKind: idxForKind });
            }
            return tasks;
        }

        /* Apply user scope config: include/exclude subtrees (planner note ~plannerScope).
           Empty subtree list → no scope filter (full-tree scan).
           Include mode with empty subtree list is special-cased upstream
           (the scan is skipped entirely), so here we only need to handle the
           "subtrees present" path. */
        const expandedSubtrees = expandSubtrees(subtreeRoots);
        const expandedArr = [...expandedSubtrees];
        let SCOPE_CLAUSE = '1=1';
        if (expandedArr.length) {
            const list = sqlList(expandedArr);
            SCOPE_CLAUSE = mode === 'include'
                ? `n.noteId IN (${list})`
                : `n.noteId NOT IN (${list})`;
        }

        /* Always exclude infrastructure notes (this JSX note, state, config).
           Hardcoded into the SQL — invisible to user, survives config resets. */
        const NOT_INFRASTRUCTURE = sysNoteIds && sysNoteIds.length
            ? `n.noteId NOT IN (${sqlList(sysNoteIds)})`
            : '1=1';

        /* Select in-scope text notes, then read content in JS. We don't
           content-prefilter via SQL GLOB: synced blob rows on server builds
           aren't visible to GLOB, whereas getContent() decodes everywhere.
           Cost is loading every in-scope note — subsecond even on large bases;
           Scoping (⚙) is how users keep big bases fast. */
        const rows = api.sql.getRows(
            "SELECT noteId, title FROM notes n " +
            "WHERE isDeleted = 0 AND isProtected = 0 AND type = 'text' " +
            "AND " + SCOPE_CLAUSE + " " +
            "AND " + NOT_INFRASTRUCTURE + " " +
            "ORDER BY title COLLATE NOCASE"
        );

        const result = [];
        for (const row of rows) {
            const note = api.getNote(row.noteId);
            if (!note) continue;
            if (!includeArchived && note.hasLabel('archived')) continue;
            const content = note.getContent();
            if (!content) continue;
            const tasks = scanContent(content);
            if (tasks.length) {
                result.push({ noteId: row.noteId, title: row.title || '(no title)', tasks });
            }
        }
        return result;
    }, [kindRe, scanArchived, cfgMode, cfgSubtreeRoots, systemNoteIds]);

    return flattenGroups(groups);
}

/* Re-scan a single note. Used after mark-done and capture
   to avoid a full database scan when we know which note changed. */
async function fetchTasksForNote(noteId, { scanArchived = SCAN_ARCHIVED_DEFAULT } = {}) {
    const kindRe = KIND_RE_SOURCE;

    const groups = await runOnBackend((kindReSource, includeArchived, targetNoteId) => {
        const findRe = new RegExp(
            `(^|>|<br\\s*/?>)\\s*(${kindReSource})\\s+([\\s\\S]*?)(?=</(?:p|li|div|h[1-6])>|<br\\s*/?>|$)`,
            'g'
        );
        const cleanText = s => s
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/\s+/g, ' ')
            .trim();

        const note = api.getNote(targetNoteId);
        if (!note) return [];
        if (note.isDeleted || note.isProtected || note.type !== 'text') return [];
        if (!includeArchived && note.hasLabel('archived')) return [];
        const content = note.getContent();
        if (!content) return [];

        const tasks = [];
        const indexByKind = {};
        let m;
        findRe.lastIndex = 0;
        while ((m = findRe.exec(content)) !== null) {
            const kind = m[2];
            const text = cleanText(m[3]);
            const idxForKind = (indexByKind[kind] = (indexByKind[kind] || 0) + 1) - 1;
            if (!text) continue;
            tasks.push({ kind, text, indexForKind: idxForKind });
        }
        if (!tasks.length) return [];
        return [{ noteId: note.noteId, title: note.title || '(no title)', tasks }];
    }, [kindRe, scanArchived, noteId]);

    return flattenGroups(groups);
}

/* Find notes tagged with any label in ATTRIBUTE_TASK_LABELS (#todo, #email, …).
   Each matching note yields exactly one task whose text is the note title.
   Uses api.getNotesWithLabel — the official high-level API — instead of raw
   SQL, so there is no manual quoting, no subtree-expansion duplication, and
   adding a new label to ATTRIBUTE_TASK_LABELS requires no other changes.
   `isAttributeTask` is set so callers skip the inline line-rewrite path. */
async function fetchAttributeTasks({
    scanArchived = SCAN_ARCHIVED_DEFAULT,
    config = DEFAULT_PLANNER_CONFIG,
    systemNoteIds = [],
} = {}) {
    const cfgMode = config.mode === 'include' ? 'include' : 'exclude';
    const cfgSubtreeRoots = (config.subtrees || []).map(s => s.noteId).filter(Boolean);
    const attrLabels = ATTRIBUTE_TASK_LABELS;

    /* runOnBackend callback must be self-contained (no closure over helpers).
       For each label we call api.getNotesWithLabel which handles deleted/
       protected filtering internally, then apply our own filters in JS:
         - skip value='done' / 'cancelled'  (closed attribute tasks)
         - skip archived      (unless scanArchived)
         - skip infrastructure notes (this JSX note, state, config)
         - apply include/exclude scope (⚙)
       De-duplicate by noteId so a note tagged with both #todo and #email
       appears only once (first matching label wins). */
    const rows = await runOnBackend((
        labels, includeArchived,
        mode, subtreeRoots, sysNoteIds
    ) => {
        function sqlList(arr) {
            return arr.map(v => "'" + String(v).replace(/'/g, "''") + "'").join(',');
        }

        /* BFS subtree expansion — reused from fetchAllTasks. */
        function expandSubtrees(rootIds) {
            const expanded = new Set();
            if (!rootIds || !rootIds.length) return expanded;
            let frontier = rootIds.filter(Boolean);
            for (const id of frontier) expanded.add(id);
            for (let depth = 0; depth < 50 && frontier.length; depth++) {
                const children = api.sql.getRows(
                    `SELECT DISTINCT noteId FROM branches
                     WHERE parentNoteId IN (${sqlList(frontier)}) AND isDeleted = 0`
                );
                const next = [];
                for (const r of children) {
                    if (!expanded.has(r.noteId)) { expanded.add(r.noteId); next.push(r.noteId); }
                }
                frontier = next;
            }
            return expanded;
        }

        const scopeSet = expandSubtrees(subtreeRoots);
        const sysSet   = new Set(sysNoteIds || []);

        const inScope = (noteId) => {
            if (sysSet.has(noteId)) return false;
            if (!scopeSet.size) return true;                  // no subtree filter
            return mode === 'include' ? scopeSet.has(noteId) : !scopeSet.has(noteId);
        };

        const seen   = new Set();
        const result = [];

        for (const label of labels) {
            /* api.getNotesWithLabel returns BNote objects for all non-deleted,
               non-protected notes carrying this label at any value. */
            const notes = api.getNotesWithLabel(label);
            for (const note of notes) {
                if (seen.has(note.noteId)) continue;
                /* Skip completed tasks — label value set to 'done' by markAttributeTaskDone. */
                const lv = note.getLabelValue(label);
                if (lv === 'done' || lv === 'cancelled') continue;
                if (!includeArchived && note.hasLabel('archived')) continue;
                if (!inScope(note.noteId)) continue;
                seen.add(note.noteId);
                result.push({
                    noteId:    note.noteId,
                    title:     note.title || '(no title)',
                    attrLabel: label,
                    attrValue: note.getLabelValue(label) || null,
                });
            }
        }
        return result;
    }, [attrLabels, scanArchived, cfgMode, cfgSubtreeRoots, systemNoteIds]);

    /* Map label name → planner kind: 'todo' → 'TODO', anything else → 'TODO'. */
    const labelToKind = (label) => {
        const up = label.toUpperCase();
        return KINDS[up] ? up : 'TODO';
    };

    /* Parse a recurrence interval from the label value (#todo=1w, #email=3d).
       The value is just the bare interval token without the ~ prefix used by
       inline tasks, so we normalise it by prepending ~ before parsing. */
    const parseAttrValue = (value) => {
        const out = { interval: null, isoDate: null, priority: null, progress: 0 };
        if (!value || value === 'done' || value === 'cancelled') return out;
        for (const tok of String(value).trim().split(/\s+/)) {
            if (/^~?\d+[dw]$/.test(tok)) out.interval = parseInterval(tok.startsWith('~') ? tok : `~${tok}`);
            else if (/^@?\d{4}-\d{2}-\d{2}$/.test(tok)) out.isoDate = tok.replace(/^@/, '');
            else if (/^![1-3]$/.test(tok)) out.priority = parseInt(tok.slice(1), 10);
            else if (/^\[\d{1,3}%\]$/.test(tok)) out.progress = parseProgress(tok);
        }
        return out;
    };

    return rows.map(r => {
        const kind     = labelToKind(r.attrLabel);
        const text     = r.title;
        const meta     = parseTaskMeta(text);
        const val      = parseAttrValue(r.attrValue);
        const interval = val.interval;
        // Strip the interval value from the id slug so changing the cadence
        // (e.g. #todo=1w → #todo=2w) doesn't re-key the task and orphan its schedule.
        const idText = text
            .trim()
            .replace(/\s+/g, '_')
            .slice(0, 48);
        /* Distinct id prefix prevents collision with inline-task ids from the same note. */
        const id = `${r.noteId}::ATTR::${r.attrLabel}::${idText}`;
        return {
            id,
            kind,
            text,
            tags:          meta.tags,
            isoDate:       val.isoDate || meta.isoDate,   // label value wins over title
            interval,
            priority:      val.priority,
            progress:      val.progress,
            attrValue:     r.attrValue,
            indexForKind:  0,          // not used for attribute tasks
            noteId:        r.noteId,
            noteTitle:     r.title,
            isAttributeTask: true,
            attrLabel:     r.attrLabel,
        };
    });
}

/* Flatten {noteId, title, tasks:[...]} groups */
function flattenGroups(groups) {
    const all = [];
    for (const g of groups) {
        for (const t of g.tasks) {
            const meta = parseTaskMeta(t.text);
            const interval = parseInterval(t.text);   // null = ordinary one-off
            // id is only a React key and the migration's lookup key for legacy
            // #plannerdata entries (same formula as before, so old keys match).
            const idText = t.text
                .replace(/(^|\s)~\d+[dw](?=\s|$)/g, ' ')
                .trim()
                .replace(/\s+/g, '_')
                .slice(0, 48);
            const id = `${g.noteId}::${t.kind}::${idText}`;
            all.push({
                id,
                kind: t.kind,
                text: t.text,
                tags: meta.tags,
                isoDate: meta.isoDate,
                interval,                              // { token, n, unit } | null
                priority: parsePriority(t.text),       // 1|2|3|null
                progress: parseProgress(t.text),       // 0..100
                indexForKind: t.indexForKind,
                noteId: g.noteId,
                noteTitle: g.title,
            });
        }
    }
    return all;
}

/* Mark done: wrap the line in a grey span and replace prefix with DONE.
   Replaces the `<kind> <body>` occurrence (up to a line/block boundary) with
   `<span style="color:#cfcfcf">DONE <body></span>`.

   Targeting is index + content verified to survive edits between scan and
   click: we prefer the match whose running kind-index equals indexForKind AND
   whose cleaned body equals the body the user saw. If that exact pair isn't
   found (note shifted), we fall back to the first match whose cleaned body
   matches, and only as a last resort to the positional index. This prevents
   silently marking the wrong line when content changed underneath us.
   Returns { ok, matched } so the caller can surface a stale-state warning.

   mode 'cancel' writes `<span style="color:…"><s>CANCELLED <body></s></span>`
   instead. <s> is CKEditor's native strikethrough element, so the line-through
   survives opening the note in edit mode (an inline text-decoration style
   would be stripped by the editor). Neither DONE nor CANCELLED is a kind, so
   the rewritten line is never re-scanned as a task. */
async function markTaskDone(task, doneTextColor, expectedText, mode = 'done') {
    const stampIso = toLocalIsoDate(todayBase());   // close stamp: "✓ YYYY-MM-DD" / "✕ YYYY-MM-DD"
    return await runAsyncOnBackendWithManualTransactionHandling(async (noteId, kind, indexForKind, doneColor, wantText, closeMode, stamp) => {
        const note = api.getNote(noteId);
        if (!note) return { ok: false, matched: false };
        let content = note.getContent();

        const cleanText = s => s
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/\s+/g, ' ')
            .trim();

        // Capture: leading boundary, leading whitespace, body (greedy until block-end)
        const re = new RegExp(
            `((?:^|>|<br\\s*/?>))(\\s*)${kind}\\s+([\\s\\S]*?)(?=</(?:p|li|div|h[1-6])>|<br\\s*/?>|$)`,
            'g'
        );

        // First pass: collect every candidate so we can choose deliberately
        // rather than rewriting blindly on the first index hit.
        const matches = [];
        let m;
        re.lastIndex = 0;
        let kindCount = 0;
        while ((m = re.exec(content)) !== null) {
            matches.push({
                start: m.index,
                full: m[0],
                boundary: m[1],
                ws: m[2],
                body: m[3],
                cleaned: cleanText(m[3]),
                kindIndex: kindCount++,
            });
        }
        if (!matches.length) return { ok: false, matched: false };

        // Choose target: (1) exact index+text, (2) first text match, (3) index.
        const wanted = wantText == null ? null : String(wantText);
        let target = null;
        if (wanted != null) {
            target = matches.find(x => x.kindIndex === indexForKind && x.cleaned === wanted)
                  || matches.find(x => x.cleaned === wanted);
        }
        if (!target) target = matches.find(x => x.kindIndex === indexForKind) || null;
        if (!target) return { ok: false, matched: false };

        // Rewrite exactly the chosen occurrence by its byte offset, so other
        // identical lines are untouched.
        const before = content.slice(0, target.start);
        const after = content.slice(target.start + target.full.length);
        const rewritten = closeMode === 'cancel'
            ? `${target.boundary}${target.ws}<span style="color:${doneColor}"><s>CANCELLED ${target.body.replace(/\s+$/, '')} ✕ ${stamp}</s></span>`
            : `${target.boundary}${target.ws}<span style="color:${doneColor}">DONE ${target.body.replace(/\s+$/, '')} ✓ ${stamp}</span>`;
        note.setContent(before + rewritten + after);
        await note.save();   // explicit persist

        // matched=false flags that we fell back off the expected index/text,
        // i.e. the note had shifted — the caller does a full reload to resync.
        const exact = wanted != null
            && target.kindIndex === indexForKind
            && target.cleaned === wanted;
        return { ok: true, matched: exact };
    }, [task.noteId, task.kind, task.indexForKind, doneTextColor, expectedText, mode, stampIso]);
}

/* Rewrite a task's scheduling tokens in its source line. `changes` may hold
     date:     'YYYY-MM-DD' (replace or append @date) | null (remove it)
     priority: 1|2|3 (replace or append !n)              | null (remove it)
     progress: 1..100 (replace or append [n%])           | 0/null (remove it)
   Keys that are absent are left alone. A relative @today/@mon token counts as
   the line's date token. Uses the same index + text verified targeting as
   markTaskDone and never guesses: if the line can't be found it returns
   { ok:false, matched:false } and the caller rescans. */
async function rewriteTaskTokens(task, changes, expectedText) {
    return await runAsyncOnBackendWithManualTransactionHandling(async (noteId, kind, indexForKind, wantText, ch) => {
        const note = api.getNote(noteId);
        if (!note) return { ok: false, matched: false };
        const content = note.getContent();

        const cleanText = s => s
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/\s+/g, ' ')
            .trim();

        const re = new RegExp(
            `((?:^|>|<br\\s*/?>))(\\s*)${kind}(\\s+)([\\s\\S]*?)(?=</(?:p|li|div|h[1-6])>|<br\\s*/?>|$)`,
            'g'
        );
        const matches = [];
        let m;
        let kindCount = 0;
        while ((m = re.exec(content)) !== null) {
            matches.push({
                start: m.index, full: m[0], boundary: m[1], ws: m[2], sep: m[3], body: m[4],
                cleaned: cleanText(m[4]), kindIndex: kindCount++,
            });
        }
        if (!matches.length) return { ok: false, matched: false };
        const wanted = wantText == null ? null : String(wantText);
        let target = null;
        if (wanted != null) {
            target = matches.find(x => x.kindIndex === indexForKind && x.cleaned === wanted)
                  || matches.find(x => x.cleaned === wanted);
        }
        if (!target) return { ok: false, matched: false };

        // A token sits in the body's text, never inside a tag attribute: it
        // must follow start / whitespace / &nbsp; / a tag end, and end at
        // whitespace, a tag or the end.
        const B = '(^|\\s|>|&nbsp;)';
        const E = '(?=\\s|<|&nbsp;|$)';
        const setToken = (body, tokenRe, value) => {
            const tm = body.match(tokenRe);
            if (value) {
                if (tm) return body.slice(0, tm.index) + tm[1] + value + body.slice(tm.index + tm[0].length);
                const trail = body.match(/(?:\s|&nbsp;)*$/)[0];
                return body.slice(0, body.length - trail.length) + ' ' + value + trail;
            }
            if (!tm) return body;
            const keep = tm[1] === '>' ? '>' : '';
            return body.slice(0, tm.index) + keep + body.slice(tm.index + tm[0].length);
        };

        let body = target.body;
        if ('date' in ch) {
            body = setToken(body, new RegExp(B + '@(?:today|tomorrow|mon|tue|wed|thu|fri|sat|sun|\\d{4}-\\d{2}-\\d{2})' + E, 'i'),
                ch.date ? '@' + ch.date : null);
        }
        if ('priority' in ch) {
            body = setToken(body, new RegExp(B + '![1-3]' + E), ch.priority ? '!' + ch.priority : null);
        }
        if ('progress' in ch) {
            body = setToken(body, new RegExp(B + '\\[\\d{1,3}%\\]' + E), ch.progress ? '[' + ch.progress + '%]' : null);
        }
        if (body === target.body) return { ok: true, matched: true, changed: false, text: target.cleaned };

        const rewritten = `${target.boundary}${target.ws}${kind}${target.sep}${body}`;
        note.setContent(content.slice(0, target.start) + rewritten + content.slice(target.start + target.full.length));
        await note.save();
        return { ok: true, matched: true, changed: true, text: cleanText(body) };
    }, [task.noteId, task.kind, task.indexForKind, expectedText, changes]);
}

/* Same token changes for a whole-note task: the tokens live in the label
   value, e.g. #todo=2026-12-04 !1 [40%] 1w. */
async function rewriteAttrTokens(task, changes) {
    return await runAsyncOnBackendWithManualTransactionHandling(async (noteId, label, ch) => {
        const note = api.getNote(noteId);
        if (!note) return { ok: false };
        const toks = String(note.getLabelValue(label) || '').trim().split(/\s+/).filter(Boolean);
        const keep = toks.filter(t => {
            if ('date' in ch && /^@?\d{4}-\d{2}-\d{2}$/.test(t)) return false;
            if ('priority' in ch && /^![1-3]$/.test(t)) return false;
            if ('progress' in ch && /^\[\d{1,3}%\]$/.test(t)) return false;
            return true;
        });
        if (ch.date) keep.unshift(ch.date);
        if (ch.priority) keep.push('!' + ch.priority);
        if (ch.progress) keep.push('[' + ch.progress + '%]');
        await note.setLabel(label, keep.join(' '));
        return { ok: true };
    }, [task.noteId, task.attrLabel, changes]);
}

/* Mark an attribute task done by setting its label value to 'done'
   (e.g. #todo -> #todo=done, #email -> #email=done), or 'cancelled' when the
   card's ✕ is used.
   The label stays on the note so it remains findable; the scan query
   excludes value='done' so it no longer appears as an open task. */
async function markAttributeTaskDone(task, value = 'done') {
    await runAsyncOnBackendWithManualTransactionHandling(
        async (noteId, attrLabel, labelValue) => {
            const note = api.getNote(noteId);
            if (!note) return;
            await note.setLabel(attrLabel, labelValue);
            await note.save();
        },
        [task.noteId, task.attrLabel, value]
    );
}

/* Escape text destined for note HTML so typed markup (e.g. "a < b", an <img>
   tag) is stored as literal text, not interpreted. cleanText decodes these
   entities back when the task is later scanned, so display is unaffected. */
function escapeHtml(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/* Append a new task to today's daily note.
   If the typed text starts with a known kind followed by a space, use that
   kind verbatim. Otherwise default to TODO. */
async function appendTodoToToday(text) {
    const prefixRe = new RegExp(`^(${KIND_RE_SOURCE})\\s+(.+)$`);
    const m = text.match(prefixRe);
    const kind = m ? m[1] : 'TODO';
    const body = m ? m[2] : text;
    const lineText = escapeHtml(`${kind} ${resolveRelativeDates(body)}`);

    return await runAsyncOnBackendWithManualTransactionHandling(async (line) => {
        const note = api.getTodayNote();
        if (!note) throw new Error("Couldn't get or create today's daily note");
        const current = note.getContent() || '';
        note.setContent(current + `<p>${line}</p>`);
        await note.save();   // explicit — don't rely on setContent auto-persisting
        return { noteId: note.noteId, title: note.title };
    }, [lineText]);
}

/* ── DATE HELPERS ──────────────────────────────────────────────── */

function todayBase() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
}

function getWeekCols(offset) {
    const base = todayBase();
    const ref = new Date(base);
    ref.setDate(base.getDate() + offset * 7);
    const dow = ref.getDay();
    const mon = new Date(ref);
    mon.setDate(ref.getDate() + (dow === 0 ? -6 : 1 - dow));
    const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    return labels.map((label, i) => {
        const d = new Date(mon);
        d.setDate(mon.getDate() + i);
        const iso = toLocalIsoDate(d);
        return {
            key: iso,
            label,
            dateStr: `${d.getDate()}/${d.getMonth() + 1}`,
            isToday: d.getTime() === base.getTime(),
        };
    });
}

function weekLabel(cols) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (!cols || !cols.length) return '';
    // Use the shared isoToLocalDate parser (numeric constructor, no UTC shift)
    // so every ISO-string parse in the file goes through one code path.
    const d0 = isoToLocalDate(cols[0].key);
    const d1 = isoToLocalDate(cols[cols.length - 1].key);
    if (!d0 || !d1) return '';
    if (cols.length === 1) {
        return `${cols[0].label} ${d0.getDate()} ${months[d0.getMonth()]} ${d0.getFullYear()}`;
    }
    if (d0.getMonth() === d1.getMonth())
        return `${d0.getDate()}–${d1.getDate()} ${months[d0.getMonth()]} ${d0.getFullYear()}`;
    return `${d0.getDate()} ${months[d0.getMonth()]} – ${d1.getDate()} ${months[d1.getMonth()]} ${d1.getFullYear()}`;
}

function getDayCol(offset) {
    const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const base = todayBase();
    const d = new Date(base);
    d.setDate(base.getDate() + offset);
    const iso = toLocalIsoDate(d);
    return {
        key: iso,
        label: labels[d.getDay()],
        dateStr: `${d.getDate()}/${d.getMonth() + 1}`,
        isToday: d.getTime() === base.getTime(),
    };
}

function isoToLocalDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return null;
    const [y, m, d] = iso.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    date.setHours(0, 0, 0, 0);
    return isNaN(date.getTime()) ? null : date;
}

function dayOffsetForIso(iso) {
    const target = isoToLocalDate(iso);
    if (!target) return 0;
    const base = todayBase();
    return Math.round((target.getTime() - base.getTime()) / 86400000);
}

function weekOffsetForIso(iso) {
    const target = isoToLocalDate(iso);
    if (!target) return 0;
    const base = todayBase();
    const mondayOf = (date) => {
        const d = new Date(date);
        const dow = d.getDay();
        d.setDate(d.getDate() + (dow === 0 ? -6 : 1 - dow));
        d.setHours(0, 0, 0, 0);
        return d;
    };
    return Math.round((mondayOf(target).getTime() - mondayOf(base).getTime()) / (86400000 * 7));
}

function relativeIsoDate(days, baseIso = null) {
    const d = isoToLocalDate(baseIso) || todayBase();
    d.setDate(d.getDate() + days);
    return toLocalIsoDate(d);
}

const VIEW_MODES = {
    WEEK: 'week',
    WORK: 'work',
    DAY: 'day',
};

/* Short "27 May" / "27 May '25" formatter for the overdue badge.
   Omits the year if it matches the current year. */
function formatOverdueDate(iso) {
    if (!iso || typeof iso !== 'string') return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const d = isoToLocalDate(iso);
    if (!d) return iso;
    const day = d.getDate();
    const mon = months[d.getMonth()];
    const yr = d.getFullYear();
    const thisYear = new Date().getFullYear();
    return yr === thisYear ? `${day} ${mon}` : `${day} ${mon} '${String(yr).slice(2)}`;
}

/* ── ORDER + FILTER HELPERS ────────────────────────────────────── */

function applyFilters(tasks, filters) {
    const { kinds, tags, tagMode } = filters;
    return tasks.filter(t => {
        // Kind filter: if no kinds selected (empty set), show all
        if (kinds && kinds.size > 0 && !kinds.has(t.kind)) return false;
        // Tag filter: AND requires every selected tag, OR requires any.
        // Default to AND if tagMode isn't set (backward compat).
        if (tags && tags.size > 0) {
            if (tagMode === 'OR') {
                let any = false;
                for (const tag of tags) {
                    if (t.tags.includes(tag)) { any = true; break; }
                }
                if (!any) return false;
            } else {
                for (const tag of tags) {
                    if (!t.tags.includes(tag)) return false;
                }
            }
        }
        return true;
    });
}

/* Backlog = unscheduled tasks (sorted), then past-due ones (scheduled before
   today) tagged isOverdue so they show a marker and stay reachable from any
   week. Overdue come first, oldest first. */
function getBacklog(tasks, todayIso) {
    const unplanned = [];
    const overdue = [];
    for (const t of tasks) {
        if (!t.isoDate) unplanned.push(t);
        else if (todayIso && t.isoDate < todayIso) overdue.push({ ...t, isOverdue: true, overdueDate: t.isoDate });
    }
    const byDate = sortTasks(overdue).sort((a, b) => a.isoDate.localeCompare(b.isoDate));  // stable
    return [...byDate, ...sortTasks(unplanned)];
}

function getDayTasks(tasks, iso) {
    return sortTasks(tasks.filter(t => t.isoDate === iso));
}

/* ── CSS — built from the resolved theme ───────────────────────── */

/* Builds the planner's CSS for a given resolved theme. */
function buildStyle(theme) {
    return `
.pl-root { display:flex; flex-direction:column; height:100%; overflow:hidden;
           font-family: var(--detail-font-family,"Segoe UI",sans-serif);
           font-size:14px; color:${theme.text}; background:${theme.bgRoot}; }

.pl-header { display:flex; align-items:center; gap:7px; padding:10px 16px;
             flex-shrink:0; border-bottom:1px solid ${theme.border};
             flex-wrap:wrap; background:${theme.bgRoot}; }

.pl-board { display:flex; gap:10px; overflow-x:auto;
            padding:0 16px 20px; flex:1; align-items:flex-start;
            -webkit-overflow-scrolling:touch; }

.pl-col { flex-shrink:0; display:flex; flex-direction:column; border-radius:8px;
          border:1px solid ${theme.border};
          background:${theme.bgPanel};
          max-height:calc(100vh - 240px); position:relative; }
.pl-col.today { border-color:#89b4fa; border-width:2px; }

.pl-col-head { padding:10px 12px 8px; border-bottom:1px solid ${theme.border};
               flex-shrink:0; }
.pl-col-label { font-size:14px; font-weight:700; text-transform:uppercase;
                letter-spacing:.08em; color:${theme.textMuted}; }
.pl-col.today .pl-col-label { color:#5a7fb8; }
.pl-col-sub { font-size:13px; color:${theme.textMuted}; margin-top:2px; }

.pl-tasks { padding:8px; display:flex; flex-direction:column; gap:6px;
            overflow-y:auto; flex:1; min-height:64px; }
.pl-task { background:${theme.bgTask}; border-radius:5px;
           padding:7px 10px; font-size:15px; line-height:1.4; cursor:pointer;
           border:1.5px solid transparent; transition:border-color .1s, opacity .15s;
           user-select:none; color:${theme.text}; }
.pl-task:hover { border-color:${theme.border}; }
.pl-task.dragging { opacity:.35; cursor:grabbing; }
.pl-task[draggable="true"] { cursor:grab; }
.pl-task-note { font-size:12px; color:${theme.textMuted}; margin-top:3px;
                overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pl-task-note-attr { font-style:italic; opacity:.6; }
.pl-task-kind { display:inline-block; font-size:10px; font-weight:700;
                padding:1px 5px; border-radius:3px; margin-right:5px;
                vertical-align:middle; letter-spacing:.05em; color:#fff; }
.pl-task-date { color:${theme.colorDateTag}; }
/* Recurring marker inside the kind chip. Kept static — an animated spinner
   would read as "loading" and clash with the done button's .working state. */
.pl-recur-mark { margin-left:4px; font-weight:400; opacity:.95; cursor:default; }

.pl-drop { display:none; height:40px; border:2px dashed ${theme.border};
           border-radius:5px; opacity:.5; }
.pl-tasks.drag-over { background:rgba(137,180,250,.10); }
.pl-tasks.drag-over .pl-drop { display:block; }
.pl-insert-marker { height:2px; border-radius:2px; flex-shrink:0;
                    background:#89b4fa; margin:2px 0; pointer-events:none; }

.pl-resize-handle { position:absolute; top:0; right:-3px; width:7px; height:100%;
                    cursor:col-resize; z-index:5; background:transparent;
                    transition:background .15s; }
.pl-resize-handle:hover, .pl-resize-handle.dragging {
    background:#89b4fa; opacity:.5;
}
body.pl-resizing { cursor:col-resize !important; user-select:none; }
body.pl-resizing * { cursor:col-resize !important; }

.pl-btn { background:${theme.bgRoot}; border:1px solid ${theme.border}; border-radius:5px;
          color:${theme.text}; font-size:14px; padding:3px 10px;
          cursor:pointer; line-height:1.4; }
.pl-btn:hover { background:${theme.bgHover}; }
.pl-btn.icon { font-size:19px; width:28px; height:26px; padding:0; }
.pl-btn.muted { color:${theme.textMuted}; }
.pl-btn:disabled { opacity:.5; cursor:not-allowed; }
.pl-icon-btn { display:inline-flex; align-items:center; justify-content:center; }
.pl-icon-btn svg { display:block; }

.pl-capture { display:flex; gap:6px; padding:8px 16px; flex-shrink:0;
              border-bottom:1px solid ${theme.border}; background:${theme.bgRoot}; }
.pl-capture input { flex:1; background:${theme.bgRoot};
                    border:1px solid ${theme.border}; border-radius:5px;
                    color:${theme.text}; font-size:14px; padding:6px 10px;
                    font-family:inherit; }
.pl-capture input:focus { outline:1px solid #89b4fa; }

/* Filter dropdown uses position:fixed to escape the root's overflow:hidden;
   its position is computed from the trigger's rect at open time. */
.pl-filter-wrap { position:relative; }
.pl-filter-panel { position:fixed; z-index:9998;
                   background:${theme.bgRoot}; border:1px solid ${theme.border}; border-radius:6px;
                   box-shadow:0 4px 12px rgba(0,0,0,.12);
                   padding:10px 12px; min-width:200px; max-width:240px;
                   max-height:80vh; overflow-y:auto; }
.pl-filter-panel h5 { margin:0 0 4px; font-size:12px;
                      text-transform:uppercase; letter-spacing:.05em;
                      color:${theme.textMuted}; font-weight:700; }
.pl-filter-panel h5:not(:first-child) { margin-top:10px; }
.pl-filter-row { display:flex; align-items:center; gap:6px;
                 padding:3px 0; cursor:pointer; user-select:none;
                 font-size:13px; }
.pl-filter-row input { margin:0; }
.pl-filter-badge { display:inline-block; min-width:16px; height:16px;
                   padding:0 4px; border-radius:8px; font-size:10px;
                   line-height:16px; text-align:center; background:#89b4fa;
                   color:#fff; margin-left:4px; font-weight:700; }
.pl-tagmode-btn { margin-left:auto; padding:1px 6px; font-size:10px; font-weight:700;
                  border:1px solid ${theme.border}; background:${theme.bgRoot};
                  color:${theme.textMuted}; border-radius:3px; cursor:pointer;
                  letter-spacing:.05em; }

/* Done button on each card (shown on hover, always visible on mobile) */
.pl-task { position:relative; }
.pl-task-done-btn {
    position:absolute; top:5px; right:5px;
    width:18px; height:18px;
    border:1.5px solid ${theme.border}; border-radius:50%;
    background:${theme.bgRoot}; color:${theme.colorDoneBtn};
    font-size:12px; font-weight:700; line-height:1;
    display:flex; align-items:center; justify-content:center;
    cursor:pointer; opacity:0;
    transition:opacity .12s, background .12s, border-color .12s;
}
.pl-task:hover .pl-task-done-btn { opacity:1; }
/* Cancel (✕) takes the top-right corner; ✓ sits directly below it. */
.pl-task-cancel-btn {
    position:absolute; top:5px; right:5px;
    width:18px; height:18px;
    border:1.5px solid ${theme.border}; border-radius:50%;
    background:${theme.bgRoot}; color:${theme.colorCancelBtn};
    font-size:11px; font-weight:700; line-height:1;
    display:flex; align-items:center; justify-content:center;
    cursor:pointer; opacity:0;
    transition:opacity .12s, background .12s, border-color .12s;
}
.pl-task-done-btn { top:27px; }
/* ⋯ opens the move/priority menu; phones only (no drag, no right-click). */
.pl-task-more-btn {
    position:absolute; top:49px; right:5px;
    width:18px; height:18px;
    border:1.5px solid ${theme.border}; border-radius:50%;
    background:${theme.bgRoot}; color:${theme.textMuted};
    font-size:12px; font-weight:700; line-height:1;
    display:flex; align-items:center; justify-content:center; cursor:pointer;
}
.pl-task:hover .pl-task-cancel-btn { opacity:1; }
.pl-task-cancel-btn:hover, .pl-task-cancel-btn.armed {
    opacity:1; background:${theme.colorCancelBtn}; border-color:${theme.colorCancelBtn}; color:#fff;
}
.pl-task-cancel-btn.working { opacity:1; background:${theme.bgHover}; cursor:wait; }
/* Being closed (✓/✕): keep the slot, fade out, swallow further clicks. */
.pl-task.closing { opacity:.35; pointer-events:none; transition:opacity .15s; }
/* Priority badge (!1 … !3) next to the kind chip. */
.pl-prio { display:inline-block; font-size:10px; font-weight:800; line-height:1;
           padding:2px 4px; margin-right:4px; border-radius:3px; vertical-align:1px; color:#fff; }
.pl-prio-1 { background:#e74c3c; }
.pl-prio-2 { background:#ed7a2a; }
.pl-prio-3 { background:#7f8c8d; }
.pl-context-prio { display:flex; gap:4px; padding:2px 8px 6px; }
.pl-prio-btn { border:1px solid ${theme.border}; border-radius:4px; padding:2px 7px; cursor:pointer;
               font-size:12px; font-weight:700; color:#fff; opacity:.75; }
.pl-prio-btn:hover, .pl-prio-btn.active { opacity:1; box-shadow:0 0 0 2px ${theme.text} inset; }
.pl-prio-btn.none { background:${theme.bgRoot}; color:${theme.text}; font-weight:500; }
/* One-time migration banner (legacy #plannerdata state). */
.pl-migrate { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; padding:10px 16px;
              background:rgba(237,122,42,.12); border-bottom:1px solid rgba(237,122,42,.5); font-size:13px; }
.pl-migrate-text { flex:1 1 400px; }
.pl-migrate-actions { display:flex; gap:6px; }
.pl-migrate-list { flex:1 1 100%; max-height:240px; overflow:auto; font-size:12px;
                   border:1px solid ${theme.border}; border-radius:4px; background:${theme.bgRoot}; }
.pl-migrate-row { display:grid; grid-template-columns:150px 1fr 200px; gap:8px; padding:3px 8px;
                  border-bottom:1px solid ${theme.border}; }
.pl-migrate-change { font-family:var(--monospace-font-family, monospace); color:#ed7a2a; }
.pl-migrate-note { color:${theme.textMuted}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
/* Glow over the task line in the opened note (see flashTaskLine). */
.pl-line-flash {
    position:fixed; z-index:9999; pointer-events:none; border-radius:6px;
    background:rgba(237,122,42,.28); box-shadow:0 0 0 2px rgba(237,122,42,.85);
    animation:pl-line-flash 1.9s ease-out forwards;
}
@keyframes pl-line-flash {
    0% { opacity:0; } 10% { opacity:1; } 35% { opacity:.55; } 50% { opacity:1; } 100% { opacity:0; }
}
.pl-task-done-btn:hover {
    background:${theme.colorDoneBtn}; border-color:${theme.colorDoneBtn}; color:#fff;
}
.pl-task-done-btn.working { opacity:1; background:${theme.bgHover}; cursor:wait; }
/* Always visible on touch devices (no hover) */
@media (hover: none) {
    .pl-task-done-btn { opacity:.7; }
    .pl-task-cancel-btn { opacity:.7; }
}

/* ── Phone layout: tab strip + one full-width column ── */
.pl-root.mobile .pl-header { padding:8px 10px; gap:6px; }
.pl-root.mobile .pl-board { display:block; overflow-x:hidden; overflow-y:auto;
                            padding:0 10px 110px; }
.pl-root.mobile .pl-col { width:auto; max-height:none; }
.pl-root.mobile .pl-col-head { display:none; }
.pl-root.mobile .pl-tasks { overflow:visible; }
.pl-root.mobile .pl-task { font-size:15px; padding:9px 34px 9px 11px; }
.pl-root.mobile .pl-task-done-btn,
.pl-root.mobile .pl-task-cancel-btn,
.pl-root.mobile .pl-task-more-btn { width:24px; height:24px; right:6px; opacity:.85; font-size:13px; }
.pl-root.mobile .pl-task-cancel-btn { top:6px; }
.pl-root.mobile .pl-task-done-btn { top:36px; }
.pl-root.mobile .pl-task-more-btn { top:66px; }
.pl-root.mobile .pl-task { min-height:96px; }
.pl-tabs { display:flex; gap:6px; overflow-x:auto; padding:8px 10px;
           flex-shrink:0; -webkit-overflow-scrolling:touch; scrollbar-width:none; }
.pl-tabs::-webkit-scrollbar { display:none; }
.pl-tab { flex:0 0 auto; display:flex; flex-direction:column; align-items:center;
          min-width:52px; padding:5px 9px; border-radius:8px;
          border:1px solid ${theme.border}; background:${theme.bgPanel};
          color:${theme.text}; font:inherit; cursor:pointer; }
.pl-tab-name { font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; }
.pl-tab-count { font-size:12px; color:${theme.textMuted}; margin-top:1px; }
.pl-tab.today { border-color:#89b4fa; }
.pl-tab.today .pl-tab-name { color:#5a7fb8; }
.pl-tab.active { background:#89b4fa; border-color:#89b4fa; color:#111; }
.pl-tab.active .pl-tab-name, .pl-tab.active .pl-tab-count { color:#111; }
.pl-tab .pl-tab-over { color:#e74c3c; font-weight:700; }
.pl-tab.active .pl-tab-over { color:#7a0d0d; }

/* Progress bar at the bottom edge of the card. Clicking cycles 0→25→50→75→0. */
.pl-task-progress {
    position:absolute; left:0; right:0; bottom:0;
    height:5px; border-radius:0 0 5px 5px;
    background:rgba(128,128,128,.18);
    cursor:pointer; overflow:hidden;
}
.pl-task-progress-fill {
    height:100%;
    background:${theme.colorProgress};
    opacity:.55;
    transition:width .15s, opacity .15s;
}
.pl-task-progress:hover .pl-task-progress-fill { opacity:.85; }
.pl-task-progress-label {
    position:absolute; right:6px; top:-15px;
    font-size:10px; color:${theme.textMuted};
    background:${theme.bgRoot}; padding:0 4px; border-radius:3px;
    pointer-events:none; opacity:0;
    transition:opacity .15s;
}
.pl-task-progress:hover .pl-task-progress-label { opacity:1; }
/* Add bottom padding so card content doesn't sit under the bar */
.pl-task { padding-bottom:9px; }

/* Config panel — scope (include/exclude subtrees) */
.pl-config-panel {
    padding:12px 16px;
    background:${theme.bgPanel};
    border-bottom:1px solid ${theme.border};
    flex-shrink:0;
}
.pl-config-row {
    display:flex; align-items:center; gap:12px;
    margin-bottom:10px; flex-wrap:wrap;
}
.pl-config-label {
    font-size:11px; font-weight:600; text-transform:uppercase;
    color:${theme.textMuted}; letter-spacing:0.05em;
}
.pl-mode-toggle {
    display:inline-flex; border:1px solid ${theme.border};
    border-radius:4px; overflow:hidden;
}
.pl-mode-btn {
    padding:4px 12px; font-size:12px; cursor:pointer;
    background:transparent; border:none; color:${theme.textMuted};
}
.pl-mode-btn.active {
    background:${theme.bgActive}; color:${theme.textActive}; font-weight:600;
}
.pl-dropzone {
    border:2px dashed ${theme.border};
    border-radius:6px; padding:12px;
    text-align:center; font-size:12px; color:${theme.textMuted};
    transition:background .15s, border-color .15s;
}
.pl-dropzone.over {
    background:rgba(137,180,250,0.10);
    border-color:#89b4fa; color:${theme.text};
}
.pl-chips {
    display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;
}
.pl-chip {
    display:inline-flex; align-items:center; gap:6px;
    padding:3px 6px 3px 10px;
    background:${theme.bgRoot}; border:1px solid ${theme.border};
    border-radius:12px; font-size:12px;
}
.pl-chip-title {
    max-width:200px; overflow:hidden;
    text-overflow:ellipsis; white-space:nowrap;
}
.pl-chip-x {
    cursor:pointer; padding:0 4px; border-radius:50%;
    color:${theme.textMuted}; font-weight:700;
}
.pl-chip-x:hover { color:#d97070; background:rgba(217,112,112,0.1); }
.pl-config-hint {
    font-size:11px; color:${theme.textMuted}; font-style:italic; margin-top:6px;
}
.pl-badge {
    display:inline-block; min-width:16px; height:16px;
    padding:0 4px; border-radius:8px; font-size:10px;
    line-height:16px; text-align:center;
    background:#89b4fa; color:#fff; margin-left:4px; font-weight:700;
}
.pl-btn.active {
    background:${theme.bgActive}; color:${theme.textActive}; border-color:${theme.bgActive};
}
.pl-view-toggle {
    display:inline-flex; align-items:center; gap:0;
    border:1px solid ${theme.border}; border-radius:5px; overflow:hidden;
    background:${theme.bgRoot};
}
.pl-view-btn {
    border:none; border-right:1px solid ${theme.border};
    background:${theme.bgRoot}; color:${theme.textMuted}; padding:3px 9px;
    font-size:12px; line-height:1.4; cursor:pointer;
}
.pl-view-btn:last-child { border-right:none; }
.pl-view-btn:hover { background:${theme.bgHover}; }
.pl-view-btn.active { background:${theme.bgActive}; color:${theme.textActive}; font-weight:700; }
.pl-confirm-overlay {
    position:fixed; inset:0; z-index:10000;
    background:rgba(0,0,0,.18);
    display:flex; align-items:flex-start; justify-content:center;
    padding-top:76px;
}
.pl-confirm-dialog {
    width:min(420px, calc(100vw - 32px));
    background:${theme.bgRoot}; border:1px solid ${theme.border}; border-radius:8px;
    box-shadow:0 8px 28px rgba(0,0,0,.20);
    padding:14px 16px; color:${theme.text};
}
.pl-confirm-title { font-size:15px; font-weight:700; margin-bottom:6px; }
.pl-confirm-body { font-size:13px; color:${theme.textMuted}; line-height:1.4; margin-bottom:12px; }
.pl-confirm-actions { display:flex; justify-content:flex-end; gap:8px; }
.pl-btn.danger { border-color:#d97070; color:#9b3434; }
.pl-btn.danger:hover { background:#fae9e9; }

/* Overdue badge on backlog cards (scheduled date in the past). Text span plus
   a hover-only × that clears the stored date, returning the task to unplanned. */
.pl-overdue-badge {
    display:inline-flex; align-items:center;
    margin-right:6px;
    padding:1px 2px 1px 6px;
    border-radius:4px;
    background:#fbe9b8;
    color:#7a5a00;
    font-size:11px;
    font-weight:600;
    vertical-align:middle;
    white-space:nowrap;
    gap:2px;
}
.pl-overdue-text { padding-right:2px; }
.pl-overdue-x {
    display:inline-block;
    padding:0 5px;
    border-radius:3px;
    cursor:pointer;
    color:#a37800;
    font-weight:700;
    opacity:0;
    transition:opacity .12s, background .12s, color .12s;
}
.pl-task:hover .pl-overdue-x { opacity:0.6; }
.pl-overdue-x:hover {
    opacity:1 !important;
    background:rgba(217,112,112,0.15);
    color:#a83333;
}

.pl-context-menu {
    position:fixed;
    z-index:10001;
    min-width:190px;
    background:${theme.bgRoot};
    border:1px solid ${theme.border};
    border-radius:7px;
    box-shadow:0 8px 24px rgba(0,0,0,.18);
    padding:6px;
    color:${theme.text};
}
.pl-context-title {
    padding:5px 8px 7px;
    margin-bottom:3px;
    border-bottom:1px solid ${theme.border};
    color:${theme.textMuted};
    font-size:11px;
    font-weight:700;
    text-transform:uppercase;
    letter-spacing:.05em;
    overflow:hidden;
    text-overflow:ellipsis;
    white-space:nowrap;
}
.pl-context-item {
    display:flex;
    align-items:center;
    width:100%;
    gap:8px;
    padding:6px 8px;
    border:0;
    border-radius:5px;
    background:transparent;
    color:${theme.text};
    font:inherit;
    font-size:13px;
    text-align:left;
    cursor:pointer;
}
.pl-context-item:hover { background:${theme.bgHover}; }
.pl-context-sep { height:1px; background:${theme.border}; margin:5px 4px; }
.pl-context-date {
    width:100%;
    box-sizing:border-box;
    background:${theme.bgRoot};
    color:${theme.text};
    border:1px solid ${theme.border};
    border-radius:5px;
    padding:5px 7px;
    font:inherit;
    font-size:13px;
}
`;
}

/* Inject/replace the planner's <style> tag in <head>; re-run on theme change. */
function injectStyle(css) {
    let el = document.getElementById('pl-preact-styles');
    if (!el) {
        el = document.createElement('style');
        el.id = 'pl-preact-styles';
        document.head.appendChild(el);
    }
    if (el.textContent !== css) el.textContent = css;
}

/* ── COMPONENTS ────────────────────────────────────────────────── */

function KindChip({ kind, overrides, recurring, recurTitle }) {
    const k = KINDS[kind];
    if (!k) return null;
    const color = getKindColor(kind, overrides);
    return (
        <span class="pl-task-kind" style={{ background: color }}>
            {k.label}
            {recurring && (
                <span class="pl-recur-mark" title={recurTitle} aria-label={recurTitle}>↻</span>
            )}
        </span>
    );
}

/* Render task text, styling @date / #tag / ~interval tokens as muted spans
   with a hover explanation. !n and [n%] are not shown as text — the card shows
   them as the priority badge and the progress bar. */
function renderTaskText(text) {
    const parts = [];
    const re = /(^|\s)(@\S+|#[A-Za-z][\w-]*|~\d+[dw](?=\s|$)|![1-3](?=\s|$)|\[\d{1,3}%\](?=\s|$))/g;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
        const tokenStart = m.index + m[1].length;
        const token = m[2];
        const hidden = /^![1-3]$|^\[\d{1,3}%\]$/.test(token);
        if (tokenStart > last) parts.push(text.slice(last, hidden ? m.index : tokenStart));
        if (!hidden) {
            parts.push(
                <span class="pl-task-date" key={`${tokenStart}-${token}`}
                    title={describeToken(token) || undefined}>{token}</span>
            );
        }
        last = tokenStart + token.length;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts;
}

/* Subscribe to Trilium's "entitiesReloaded" event — fired in every client
   whenever notes/attributes change (local edits, other windows, sync, API).
   The registry lives on appContext and is shared with the in-note highlighter,
   so triggerEvent is wrapped once no matter how many scripts subscribe.
   Returns an unsubscribe function. */
function onEntitiesReloaded(cb) {
    const ac = window.glob && window.glob.appContext;
    if (!ac || typeof ac.triggerEvent !== 'function') return () => {};
    if (!ac.__taskPlannerListeners) {
        ac.__taskPlannerListeners = new Set();
        const orig = ac.triggerEvent.bind(ac);
        ac.triggerEvent = function (name, data) {
            const r = orig(name, data);
            if (name === 'entitiesReloaded' && data && data.loadResults) {
                for (const l of ac.__taskPlannerListeners) {
                    try { l(data.loadResults); } catch (e) { console.error('entitiesReloaded listener:', e); }
                }
            }
            return r;
        };
    }
    ac.__taskPlannerListeners.add(cb);
    return () => ac.__taskPlannerListeners.delete(cb);
}

/* Changed note ids + whether a task-relevant label changed, from LoadResults. */
function readLoadResults(lr) {
    const ids = new Set();
    try { for (const id of (lr.getNoteIds ? lr.getNoteIds() : [])) ids.add(id); } catch (_) {}
    try {
        const c = lr.contentNoteIdToComponentId;
        if (Array.isArray(c)) c.forEach(x => x && x.noteId && ids.add(x.noteId));
    } catch (_) {}
    let attrs = false;
    try {
        const rows = lr.getAttributeRows ? lr.getAttributeRows() : [];
        attrs = rows.some(a => a && (ATTRIBUTE_TASK_LABELS.includes(a.name) || a.name === 'archived'));
        rows.forEach(a => a && a.noteId && ids.add(a.noteId));
    } catch (_) {}
    /* New, moved or deleted notes only show up as branch rows (getNoteIds()
       stays empty for a freshly created note). */
    let tree = false;
    try {
        const rows = lr.getBranchRows ? lr.getBranchRows() : [];
        rows.forEach(b => { if (b && b.noteId) { ids.add(b.noteId); tree = true; } });
    } catch (_) {}
    return { ids, attrs, tree };
}

/* After opening a task's note in a split, scroll its line into view and
   flash a glow over it. The glow is a fixed overlay on <body>, so the note's
   own DOM (and the editor) is never touched. Waits up to ~4 s for the note to
   render; silently gives up if the line can't be found. */
async function flashTaskLine(ntxId, task) {
    const squash = s => (s || '').replace(/\s+/g, '');
    const want = squash(task.kind + task.text).slice(0, 40);
    for (let i = 0; i < 40; i++) {
        const pane = ntxId && (document.querySelector(`.note-split[data-ntx-id="${ntxId}"]`)
            || document.querySelector(`[data-ntx-id="${ntxId}"]`));
        const scope = pane || document;
        const hit = [...scope.querySelectorAll('.ck-content p, .ck-content li')]
            .find(el => el.getBoundingClientRect().width > 0 && squash(el.textContent).startsWith(want));
        if (hit) {
            hit.scrollIntoView({ block: 'center', behavior: 'smooth' });
            await new Promise(r => setTimeout(r, 450));
            const r = hit.getBoundingClientRect();
            const glow = document.createElement('div');
            glow.className = 'pl-line-flash';
            Object.assign(glow.style, {
                left: `${r.left - 6}px`, top: `${r.top - 3}px`,
                width: `${r.width + 12}px`, height: `${r.height + 6}px`,
            });
            document.body.appendChild(glow);
            setTimeout(() => glow.remove(), 2000);
            return true;
        }
        await new Promise(r => setTimeout(r, 100));
    }
    return false;
}

let lastDoneClickAt = 0;   // shared across cards: see handleDone

/* After a card leaves its slot (closed, or a recurring card moved on) the
   column re-flows — cards slide up, or down when the column is scrolled to the
   bottom — so a different card ends up under a stationary pointer. Until the
   mouse actually moves, clicks on cards (✓, ✕, open) are ignored, so that card
   can't be closed or opened by a click aimed at the one that just left.
   Chrome also fires synthetic mousemoves on re-layout at the same position;
   those are ignored by requiring a few pixels of real movement. */
let pointerSettled = true;
let settleOrigin = null;
function unsettlePointer() { pointerSettled = false; settleOrigin = null; }
document.addEventListener('mousemove', (e) => {
    if (pointerSettled) return;
    if (!settleOrigin) { settleOrigin = [e.screenX, e.screenY]; return; }
    if (Math.abs(e.screenX - settleOrigin[0]) + Math.abs(e.screenY - settleOrigin[1]) > 4) pointerSettled = true;
}, true);
// Touch/pen have no hover and no stray-pointer problem: a tap is deliberate.
document.addEventListener('pointerdown', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse') pointerSettled = true;
}, true);

function TaskCard({ task, closing, overrides, draggable, showMore, onClick, onContextMenu, onMarkDone, onCancel, onSetProgress, onDismissOverdue, onDragStart, onDragEnd }) {
    const [working, setWorking] = useState(false);
    // Two-click cancel: first click arms the ✕ (turns red), a second click
    // within 3s cancels. Avoids a blocking confirm() dialog and accidental hits.
    const [armed, setArmed] = useState(false);
    const armTimer = useRef(null);
    useEffect(() => () => clearTimeout(armTimer.current), []);

    const handleCardClick = (e) => {
        // Only a primary-button click opens the source note. Right-click is
        // reserved for the move menu, and aux-clicks must not fall through to
        // the normal open-note handler.
        if (e.button !== 0 || e.defaultPrevented || !pointerSettled) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        onClick(e);
    };

    const handleCardAuxClick = (e) => {
        // Middle-click opens the source note in a new tab; other aux buttons do
        // nothing. Right-click is handled separately by onContextMenu.
        if (e.button === 1) { onClick(e); return; }
        e.preventDefault();
        e.stopPropagation();
    };

    const handleCardContextMenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(e);
    };

    const handleDone = async (e) => {
        e.stopPropagation();
        // Ignore the 2nd click of a double-click, clicks on a card that is
        // already being closed, and a ✓ click within 400 ms of the previous one
        // (a recurring card moves away at once, so the next card slides up).
        if (working || closing || e.detail > 1 || !pointerSettled) return;
        if (Date.now() - lastDoneClickAt < 400) return;
        lastDoneClickAt = Date.now();
        setWorking(true);
        try {
            await onMarkDone(task);
            // A recurring card isn't removed — it just moves columns — and a
            // failed close leaves the card in place, so clear the spinner.
            setWorking(false);
        }
        catch (err) { console.error(err); setWorking(false); }
    };

    const handleCancel = async (e) => {
        e.stopPropagation();
        if (working || closing || !onCancel || !pointerSettled) return;
        if (!armed) {
            setArmed(true);
            clearTimeout(armTimer.current);
            armTimer.current = setTimeout(() => setArmed(false), 3000);
            return;
        }
        clearTimeout(armTimer.current);
        setArmed(false);
        setWorking(true);
        try { await onCancel(task); }
        catch (err) { console.error(err); setWorking(false); }
    };

    // Progress click: cycle 0 → 25 → 50 → 75 → 0 (written as [n%] in the line).
    const handleProgressClick = (e) => {
        e.stopPropagation();
        const current = task.progress || 0;
        const next = current >= 75 ? 0 : (Math.floor(current / 25) + 1) * 25;
        onSetProgress(task, next);
    };

    const pct = Math.max(0, Math.min(100, task.progress || 0));

    return (
        <div
            class={`pl-task${closing ? ' closing' : ''}`}
            draggable={draggable && !closing}
            data-task-id={task.id}
            onClick={handleCardClick}
            onAuxClick={handleCardAuxClick}
            onContextMenu={handleCardContextMenu}
            onMouseDown={(e) => { if (e.button !== 0) e.stopPropagation(); }}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
        >
            <button
                class={`pl-task-cancel-btn${armed ? ' armed' : ''}${working ? ' working' : ''}`}
                title={armed ? 'Click again to cancel this task' : 'Cancel task'}
                onClick={handleCancel}
                draggable={false}
                onMouseDown={(e) => e.stopPropagation()}
            >
                ✕
            </button>
            <button
                class={`pl-task-done-btn${working ? ' working' : ''}`}
                title="Mark done"
                onClick={handleDone}
                draggable={false}
                onMouseDown={(e) => e.stopPropagation()}
            >
                ✓
            </button>
            {showMore && (
                <button
                    class="pl-task-more-btn"
                    title="Move or set priority"
                    onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        const r = e.currentTarget.getBoundingClientRect();
                        onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom + 4 });
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                >⋯</button>
            )}
            <div style={{ paddingRight: '20px' }}>
                <KindChip
                    kind={task.kind}
                    overrides={overrides}
                    recurring={!!task.interval}
                    recurTitle={task.interval ? recurCadenceLabel(task.interval) : undefined}
                />
                {task.priority && (
                    <span class={`pl-prio pl-prio-${task.priority}`} title={describeToken(`!${task.priority}`)}>
                        !{task.priority}
                    </span>
                )}
                {task.isOverdue && (
                    <span class="pl-overdue-badge">
                        <span
                            class="pl-overdue-text"
                            title={`Originally scheduled for ${task.overdueDate}`}
                        >
                            ⚠ {formatOverdueDate(task.overdueDate)}
                        </span>
                        <span
                            class="pl-overdue-x"
                            title="Dismiss (keep task, clear schedule)"
                            onClick={(e) => {
                                e.stopPropagation();
                                onDismissOverdue && onDismissOverdue(task);
                            }}
                            onMouseDown={(e) => e.stopPropagation()}
                            draggable={false}
                        >×</span>
                    </span>
                )}
                {renderTaskText(task.text)}
            </div>
            {task.isAttributeTask
                ? <div class="pl-task-note pl-task-note-attr">📌 note</div>
                : <div class="pl-task-note">{task.noteTitle}</div>
            }
            <div
                class="pl-task-progress"
                title={pct ? `${pct}% complete — click to advance` : 'No progress yet — click to set 25%'}
                onClick={handleProgressClick}
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div class="pl-task-progress-fill" style={{ width: `${pct}%` }} />
                {pct > 0 && <span class="pl-task-progress-label">{pct}%</span>}
            </div>
        </div>
    );
}

function Column({
    col, tasks, mobile, isResizing, widthStyle, overrides, closingIds,
    onCardClick, onCardContextMenu, onCardMarkDone, onCardCancel, onCardSetProgress, onCardDismissOverdue,
    onCardDragStart, onCardDragEnd,
    onDragOver, onDragLeave, onDrop,
    onResizeStart, insertMarkerBeforeId,
}) {
    const classes = [
        'pl-col',
        col.isToday ? 'today' : '',
        col.isBacklog ? 'backlog' : '',
    ].filter(Boolean).join(' ');

    return (
        <div class={classes} style={widthStyle}>
            <div class="pl-col-head">
                <div class="pl-col-label">{col.label}</div>
                <div class="pl-col-sub">
                    {col.dateStr}{!col.isBacklog && tasks.length ? ` · ${tasks.length}` : ''}
                </div>
            </div>
            <div
                class="pl-tasks"
                data-col={col.key}
                onDragOver={onDragOver}
                onDragLeave={onDragLeave}
                onDrop={onDrop}
            >
                {tasks.map(t => (
                    // Key belongs on the outermost mapped node (the fragment), not
                    // the inner card — otherwise Preact can't keep the optional
                    // insert-marker sibling aligned with its card during reorders.
                    <Fragment key={t.id}>
                        {insertMarkerBeforeId === t.id ? <div class="pl-insert-marker" /> : null}
                        <TaskCard
                            task={t}
                            closing={!!(closingIds && closingIds.has(t.id))}
                            overrides={overrides}
                            draggable={!mobile}
                            showMore={mobile}
                            onClick={(e) => onCardClick(t, e)}
                            onContextMenu={(e) => onCardContextMenu(t, e)}
                            onMarkDone={onCardMarkDone}
                            onCancel={onCardCancel}
                            onSetProgress={onCardSetProgress}
                            onDismissOverdue={onCardDismissOverdue}
                            onDragStart={(e) => onCardDragStart(t, e)}
                            onDragEnd={onCardDragEnd}
                        />
                    </Fragment>
                ))}
                {insertMarkerBeforeId === '__end__' ? <div class="pl-insert-marker" /> : null}
                <div class="pl-drop" />
            </div>
            {col.isBacklog && !mobile && (
                <div
                    class={`pl-resize-handle${isResizing ? ' dragging' : ''}`}
                    title="Drag to resize"
                    onMouseDown={onResizeStart}
                />
            )}
        </div>
    );
}

function CapturePanel({ onCapture, working }) {
    const [text, setText] = useState('');
    const inputRef = useRef(null);

    const submit = async () => {
        const t = text.trim();
        if (!t) return;
        await onCapture(t);
        setText('');
        inputRef.current?.focus();
    };

    return (
        <div class="pl-capture">
            <input
                ref={inputRef}
                placeholder="Capture a TODO… (try '@tomorrow', '@fri', or '#tag')"
                value={text}
                onInput={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') submit();
                    if (e.key === 'Escape') setText('');
                }}
                disabled={working}
            />
            <button class="pl-btn" onClick={submit} disabled={working || !text.trim()}>
                {working ? '…' : '+ Add'}
            </button>
        </div>
    );
}

function FilterDropdown({ allTasks, filters, onChange, overrides }) {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef(null);
    const [panelPos, setPanelPos] = useState(null);

    // Close on outside click
    useEffect(() => {
        if (!open) return;
        const handler = (e) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);

    // Compute panel position whenever it opens.
    useEffect(() => {
        if (!open) {
            setPanelPos(null);
            return;
        }
        if (!wrapRef.current) return;
        const btn = wrapRef.current.querySelector('button');
        if (!btn) return;
        const r = btn.getBoundingClientRect();
        setPanelPos({
            top: r.bottom + 4,                          // 4px below the trigger
            right: Math.max(8, window.innerWidth - r.right), // align panel right edge to button right edge
        });
    }, [open]);

    // Compute kinds and tags that actually exist
    const kindCounts = useMemo(() => {
        const c = {};
        for (const t of allTasks) c[t.kind] = (c[t.kind] || 0) + 1;
        return c;
    }, [allTasks]);
    const presentKinds = KIND_KEYS.filter(k => kindCounts[k] > 0);

    const allTags = useMemo(() => {
        const s = new Set();
        for (const t of allTasks) for (const tag of t.tags) s.add(tag);
        return Array.from(s).sort();
    }, [allTasks]);

    const toggleKind = (kind) => {
        const kinds = new Set(filters.kinds);
        if (kinds.has(kind)) kinds.delete(kind);
        else kinds.add(kind);
        onChange({ ...filters, kinds });
    };
    const toggleTag = (tag) => {
        const tags = new Set(filters.tags);
        if (tags.has(tag)) tags.delete(tag);
        else tags.add(tag);
        onChange({ ...filters, tags });
    };
    const clearAll = () => onChange({ ...filters, kinds: new Set(), tags: new Set() });
    const toggleTagMode = () => {
        const next = filters.tagMode === 'OR' ? 'AND' : 'OR';
        onChange({ ...filters, tagMode: next });
    };

    const activeCount = filters.kinds.size + filters.tags.size;
    const tagMode = filters.tagMode === 'OR' ? 'OR' : 'AND';

    return (
        <div class="pl-filter-wrap" ref={wrapRef}>
            <button class="pl-btn muted" onClick={() => setOpen(o => !o)}>
                Filter{activeCount > 0 && <span class="pl-filter-badge">{activeCount}</span>}
            </button>
            {open && (
                <div
                    class="pl-filter-panel"
                    style={panelPos ? { top: `${panelPos.top}px`, right: `${panelPos.right}px` } : { visibility: 'hidden' }}
                >
                    {presentKinds.length > 0 && (
                        <>
                            <h5>Kinds</h5>
                            {presentKinds.map(k => (
                                <label class="pl-filter-row" key={k}>
                                    <input
                                        type="checkbox"
                                        checked={filters.kinds.has(k)}
                                        onChange={() => toggleKind(k)}
                                    />
                                    <span style={{ color: getKindColor(k, overrides), fontWeight: 700 }}>
                                        {k}
                                    </span>
                                    <span style={{ color: 'var(--muted-text-color, #999)', marginLeft: 'auto' }}>
                                        {kindCounts[k]}
                                    </span>
                                </label>
                            ))}
                        </>
                    )}
                    {allTags.length > 0 && (
                        <>
                            <h5 style={{ display: 'flex', alignItems: 'center' }}>
                                <span>Tags</span>
                                <button
                                    class="pl-tagmode-btn"
                                    onClick={toggleTagMode}
                                    title={tagMode === 'AND'
                                        ? 'AND: a task must have all selected tags. Click to switch to OR.'
                                        : 'OR: a task must have any selected tag. Click to switch to AND.'}
                                >
                                    {tagMode}
                                </button>
                            </h5>
                            <div style={{ maxHeight: '160px', overflowY: 'auto' }}>
                                {allTags.map(tag => (
                                    <label class="pl-filter-row" key={tag}>
                                        <input
                                            type="checkbox"
                                            checked={filters.tags.has(tag)}
                                            onChange={() => toggleTag(tag)}
                                        />
                                        #{tag}
                                    </label>
                                ))}
                            </div>
                        </>
                    )}
                    {activeCount > 0 && (
                        <button class="pl-btn muted"
                            style={{ marginTop: '8px', width: '100%' }}
                            onClick={clearAll}>
                            Clear filters
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}


/* ── CONFIG PANEL — scope (include/exclude subtrees) ───────────── */

function ConfigPanel({ config, onChange }) {
    const [dragOver, setDragOver] = useState(false);
    const subtrees = config.subtrees || [];

    const setMode = (mode) => onChange({ ...config, mode });

    const addSubtrees = (items) => {
        const existing = new Set(subtrees.map(s => s.noteId));
        const merged = [...subtrees];
        for (const item of items) {
            if (!existing.has(item.noteId)) {
                merged.push(item);
                existing.add(item.noteId);
            }
        }
        if (merged.length !== subtrees.length) {
            onChange({ ...config, subtrees: merged });
        }
    };

    const removeSubtree = (noteId) => {
        onChange({ ...config, subtrees: subtrees.filter(s => s.noteId !== noteId) });
    };

    const onDragOver = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!dragOver) setDragOver(true);
    };
    const onDragLeave = (e) => {
        e.preventDefault();
        setDragOver(false);
    };
    const onDrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        const items = parseDragPayload(e.dataTransfer);
        if (items.length) addSubtrees(items);
    };

    return (
        <div class="pl-config-panel">
            <div class="pl-config-row">
                <span class="pl-config-label">Scope</span>
                <div class="pl-mode-toggle">
                    <button
                        class={`pl-mode-btn${config.mode === 'exclude' ? ' active' : ''}`}
                        onClick={() => setMode('exclude')}
                        title="Scan everything except these subtrees"
                    >Exclude</button>
                    <button
                        class={`pl-mode-btn${config.mode === 'include' ? ' active' : ''}`}
                        onClick={() => setMode('include')}
                        title="Scan only these subtrees"
                    >Include</button>
                </div>
            </div>

            <div
                class={`pl-dropzone${dragOver ? ' over' : ''}`}
                onDragOver={onDragOver}
                onDragEnter={onDragOver}
                onDragLeave={onDragLeave}
                onDrop={onDrop}
            >
                {dragOver
                    ? 'Drop to add subtree(s)'
                    : 'Drag notes from the tree here to add'}
            </div>

            {subtrees.length > 0 ? (
                <div class="pl-chips">
                    {subtrees.map(s => (
                        <span class="pl-chip" key={s.noteId}>
                            <span class="pl-chip-title" title={s.noteId}>📁 {s.title}</span>
                            <span
                                class="pl-chip-x"
                                onClick={() => removeSubtree(s.noteId)}
                                title="Remove"
                            >×</span>
                        </span>
                    ))}
                </div>
            ) : (
                <div class="pl-config-hint">
                    {config.mode === 'include'
                        ? '⚠ No subtrees selected — Include mode scans nothing. Drag at least one subtree above.'
                        : 'Empty list: full-tree scan.'}
                </div>
            )}
        </div>
    );
}


/* ── ROOT COMPONENT ────────────────────────────────────────────── */

/* Build the one-time migration plan from a legacy #plannerdata object:
   which lines need a date and/or progress token written so the text matches
   what the old board showed. Entries whose task no longer exists are skipped
   (counted as orphans). Nothing is written here. */
const RELATIVE_DATE_RE = /(^|\s)@(today|tomorrow|mon|tue|wed|thu|fri|sat|sun)(?=\s|$)/i;
function planMigration(legacy, tasks) {
    const byId = new Map(tasks.map(t => [t.id, t]));
    const changes = new Map();   // task.id -> { task, ch }
    let orphans = 0;
    const add = (t, key, value) => {
        const entry = changes.get(t.id) || { task: t, ch: {} };
        entry.ch[key] = value;
        changes.set(t.id, entry);
    };
    for (const key in (legacy || {})) {
        if (key.startsWith('_')) continue;
        const date = legacy[key];
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        const t = byId.get(key);
        if (!t) { orphans++; continue; }
        if (t.isoDate !== date || RELATIVE_DATE_RE.test(t.text)) add(t, 'date', date);
    }
    const prog = (legacy && legacy._progress) || {};
    for (const id in prog) {
        const t = byId.get(id);
        const v = Math.max(0, Math.min(100, parseInt(prog[id], 10) || 0));
        if (t && v && !t.progress) add(t, 'progress', v);
    }
    return { items: [...changes.values()], orphans };
}

function describeChanges(ch) {
    const parts = [];
    if ('date' in ch) parts.push(ch.date ? `@${ch.date}` : 'remove date');
    if ('priority' in ch) parts.push(ch.priority ? `!${ch.priority}` : 'remove priority');
    if ('progress' in ch) parts.push(ch.progress ? `[${ch.progress}%]` : 'remove progress');
    return parts.join(' ');
}

function PlannerApp() {
    const plannerNoteId = api.startNote ? api.startNote.noteId : null;
    const initialPrefs = useMemo(() => loadPrefs(), []);

    const [allTasks, setAllTasks] = useState([]);
    // Optimistic token changes while a write is in flight: task.id -> fields.
    // Cleared when the write finishes and the note has been re-read.
    const [pending, setPending] = useState(() => new Map());
    const allTasksRef = useRef([]);
    // Cards being closed (✓/✕): they stay in place, faded and unclickable,
    // until the note write finishes — so the card below can't slide under the
    // pointer mid-click and get closed by a double/second click.
    const [closingIds, setClosingIds] = useState(() => new Set());
    // Note writes run one at a time so quick successive actions can't overlap.
    const writeQueue = useRef(Promise.resolve());
    const serialWrite = useCallback((fn) => {
        const p = writeQueue.current.then(() => fn());
        writeQueue.current = p.catch(() => {});
        return p;
    }, []);
    const isValidMode = (m) => [VIEW_MODES.WEEK, VIEW_MODES.WORK, VIEW_MODES.DAY].includes(m);
    const [weekOffset, setWeekOffset] = useState(0);
    const [dayOffset, setDayOffset] = useState(0);
    const [viewMode, setViewMode] = useState(isValidMode(initialPrefs.viewMode) ? initialPrefs.viewMode : VIEW_MODES.WEEK);
    const [backlogWidth, setBacklogWidth] = useState(
        typeof initialPrefs.backlogWidth === 'number'
            && initialPrefs.backlogWidth >= BACKLOG_WIDTH_MIN && initialPrefs.backlogWidth <= BACKLOG_WIDTH_MAX
            ? initialPrefs.backlogWidth : BACKLOG_WIDTH_DEFAULT);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [capturing, setCapturing] = useState(false);
    const [colorOverrides, setColorOverrides] = useState({});
    const [themeOverrides, setThemeOverrides] = useState({});
    const [scanArchived, setScanArchived] = useState(SCAN_ARCHIVED_DEFAULT);

    // Scope (include/exclude subtrees) — labels/relations on the planner note.
    const [config, setConfig] = useState(DEFAULT_PLANNER_CONFIG);
    const [configLoaded, setConfigLoaded] = useState(false);
    const [showConfig, setShowConfig] = useState(false);
    const [mobileTab, setMobileTab] = useState(null);   // column key shown on phones (null = today/first)
    const [pendingClear, setPendingClear] = useState(null);
    const [contextMenu, setContextMenu] = useState(null);        // { task, x, y } | null
    const configSaveDebounceRef = useRef(null);
    const configReloadDebounceRef = useRef(null);
    const skipFirstConfigSaveRef = useRef(true);

    // Legacy state notes (older versions) and the migration offer.
    const [legacy, setLegacy] = useState(null);       // { stateNoteId, configNoteId, data } | null
    const [migration, setMigration] = useState(null); // { items, orphans, open, running, done } | null

    const [filters, setFilters] = useState(() => {
        const f = initialPrefs.filters || {};
        return { kinds: new Set(f.kinds || []), tags: new Set(f.tags || []), tagMode: f.tagMode === 'OR' ? 'OR' : 'AND' };
    });

    const dragState = useRef({ id: null, insertBeforeId: null, dragMoved: false });
    const contextMenuRef = useRef(null);
    const [insertMarker, setInsertMarker] = useState({ col: null, beforeId: null });
    const [isResizing, setIsResizing] = useState(false);

    const theme = useMemo(() => resolveTheme(themeOverrides), [themeOverrides]);
    useEffect(() => { injectStyle(buildStyle(theme)); }, [theme]);
    useEffect(() => { allTasksRef.current = allTasks; }, [allTasks]);

    /* Tasks as shown: scanned tasks with any in-flight token changes applied. */
    const viewTasks = useMemo(() => {
        if (!pending.size) return allTasks;
        return allTasks.map(t => {
            const o = pending.get(t.id);
            if (!o) return t;
            const next = { ...t };
            if ('date' in o) next.isoDate = o.date || null;
            if ('priority' in o) next.priority = o.priority || null;
            if ('progress' in o) next.progress = o.progress || 0;
            return next;
        });
    }, [allTasks, pending]);
    const viewTasksRef = useRef([]);
    useEffect(() => { viewTasksRef.current = viewTasks; }, [viewTasks]);

    /* Notes the planner must never scan: its code/render notes + legacy notes. */
    const systemNoteIds = useMemo(() => {
        const ids = [];
        if (api.startNote) ids.push(api.startNote.noteId);
        if (api.currentNote) ids.push(api.currentNote.noteId);
        if (legacy && legacy.stateNoteId) ids.push(legacy.stateNoteId);
        if (legacy && legacy.configNoteId) ids.push(legacy.configNoteId);
        return [...new Set(ids)];
    }, [legacy]);

    /* Initial load. */
    useEffect(() => {
        (async () => {
            try {
                const st = await loadPlannerSettings(plannerNoteId);
                setConfig(st.config);
                setConfigLoaded(true);
                setColorOverrides(st.colorOverrides);
                setThemeOverrides(st.themeOverrides);
                setScanArchived(st.scanArchived !== false);
                if (typeof initialPrefs.backlogWidth !== 'number' && st.labelWidth) setBacklogWidth(st.labelWidth);

                const sysIds = [api.startNote && api.startNote.noteId, api.currentNote && api.currentNote.noteId,
                    st.legacyStateNoteId, st.legacyConfigNoteId].filter(Boolean);
                const includeEmpty = st.config.mode === 'include' && !(st.config.subtrees || []).length;
                let tasks = [];
                if (!includeEmpty) {
                    const opts = { scanArchived: st.scanArchived !== false, config: st.config, systemNoteIds: [...new Set(sysIds)] };
                    const [inlineTasks, attrTasks] = await Promise.all([fetchAllTasks(opts), fetchAttributeTasks(opts)]);
                    tasks = [...inlineTasks, ...attrTasks];
                }
                setAllTasks(tasks);

                if (st.legacyStateNoteId || st.legacyConfigNoteId) {
                    const data = st.legacyStateNoteId ? (await loadLegacyState(st.legacyStateNoteId)) || {} : {};
                    setLegacy({ stateNoteId: st.legacyStateNoteId, configNoteId: st.legacyConfigNoteId, data });
                    setMigration({ ...planMigration(data, tasks), open: false, running: false, done: 0 });
                }
            } catch (err) {
                console.error(err);
                setError(String(err.message || err));
            } finally {
                setLoading(false);
            }
        })();
    }, []);

    /* Per-device prefs. */
    useEffect(() => { savePrefs({ viewMode }); }, [viewMode]);
    useEffect(() => {
        savePrefs({ filters: { kinds: [...filters.kinds], tags: [...filters.tags], tagMode: filters.tagMode || 'AND' } });
    }, [filters]);

    const includeEmpty = config.mode === 'include' && (!config.subtrees || config.subtrees.length === 0);
    const scopeConfigKey = useMemo(() => JSON.stringify({
        mode: config.mode,
        subtrees: (config.subtrees || []).map(s => s.noteId),
    }), [config.mode, config.subtrees]);

    /* Full rescan (⟳ button). */
    const reload = useCallback(async () => {
        try {
            if (includeEmpty) { setAllTasks([]); return; }
            const [inlineTasks, attrTasks] = await Promise.all([
                fetchAllTasks({ scanArchived, config, systemNoteIds }),
                fetchAttributeTasks({ scanArchived, config, systemNoteIds }),
            ]);
            setAllTasks([...inlineTasks, ...attrTasks]);
        } catch (err) {
            console.error('reload:', err);
            setError(String(err.message || err));
        }
    }, [scanArchived, config, systemNoteIds, includeEmpty]);

    /* Persist scope onto the planner note (debounced), then rescan. */
    useEffect(() => {
        if (!configLoaded) return;
        if (skipFirstConfigSaveRef.current) { skipFirstConfigSaveRef.current = false; return; }
        clearTimeout(configSaveDebounceRef.current);
        configSaveDebounceRef.current = setTimeout(async () => {
            try { if (plannerNoteId) await savePlannerScope(plannerNoteId, config); }
            catch (err) { console.error('Scope save failed:', err); setError(String(err.message || err)); }
        }, 400);
        return () => clearTimeout(configSaveDebounceRef.current);
    }, [config, configLoaded]);

    const skipFirstConfigReloadRef = useRef(true);
    useEffect(() => {
        if (!configLoaded) return;
        if (skipFirstConfigReloadRef.current) { skipFirstConfigReloadRef.current = false; return; }
        clearTimeout(configReloadDebounceRef.current);
        configReloadDebounceRef.current = setTimeout(() => { reload(); }, 500);
        return () => clearTimeout(configReloadDebounceRef.current);
        // eslint-disable-next-line — reload uses the latest config; only scope changes rescan.
    }, [scopeConfigKey, configLoaded]);

    /* Single-note rescan: replaces that note's inline tasks. */
    const reloadNote = useCallback(async (noteId) => {
        try {
            const fresh = await fetchTasksForNote(noteId, { scanArchived });
            const before = allTasksRef.current.filter(t => t.noteId === noteId && !t.isAttributeTask).map(t => t.id).sort().join('|');
            const after = fresh.map(t => t.id).sort().join('|');
            if (before !== after) unsettlePointer();   // cards shift: see pointerSettled
            setAllTasks(prev => [...prev.filter(t => t.noteId !== noteId || t.isAttributeTask), ...fresh]);
        } catch (err) {
            console.error('reloadNote:', err);
            await reload();
        }
    }, [scanArchived, reload]);

    /* ── Real time ─────────────────────────────────────────────────────
       React to note changes anywhere (this window, other windows, sync, the
       highlighter, Claude via API) without pressing ⟳:
         - a changed note that has cards, or any note when the whole tree is
           in scope → re-fetch just that note
         - a changed note outside a narrowed scope, a created/moved/deleted
           note in a narrowed scope, a #todo/#email/#archived label change,
           or a large burst → one full rescan
       Changes are batched for 400 ms. */
    const rtRef = useRef({});
    rtRef.current = { reload, reloadNote, config, systemNoteIds };
    useEffect(() => {
        const pendingIds = { ids: new Set(), attrs: false, tree: false, timer: null };
        const flush = async () => {
            const { reload, reloadNote, config, systemNoteIds } = rtRef.current;
            const ids = [...pendingIds.ids];
            const attrs = pendingIds.attrs;
            const tree = pendingIds.tree;
            pendingIds.ids.clear();
            pendingIds.attrs = false;
            pendingIds.tree = false;
            const skip = new Set(systemNoteIds || []);
            const noteIds = ids.filter(id => !skip.has(id));
            if (!noteIds.length && !attrs) return;
            const wholeTree = config.mode !== 'include' && !(config.subtrees || []).length;
            const onBoard = new Set(allTasksRef.current.map(t => t.noteId));
            if (attrs || noteIds.length > 15 || (!wholeTree && (tree || noteIds.some(id => !onBoard.has(id))))) {
                await reload();
                return;
            }
            for (const id of noteIds) await reloadNote(id);
        };
        const unsubscribe = onEntitiesReloaded((lr) => {
            const { ids, attrs, tree } = readLoadResults(lr);
            if (!ids.size && !attrs) return;
            ids.forEach(id => pendingIds.ids.add(id));
            pendingIds.attrs = pendingIds.attrs || attrs;
            pendingIds.tree = pendingIds.tree || tree;
            clearTimeout(pendingIds.timer);
            pendingIds.timer = setTimeout(flush, 400);
        });
        return () => { clearTimeout(pendingIds.timer); unsubscribe(); };
    }, []);

    /* Write token changes ({date, priority, progress}) into a task's line (or
       label value for whole-note tasks). The card moves at once (optimistic);
       the note is then re-read so the board reflects the actual text. */
    const writeTask = useCallback(async (task, changes) => {
        if (!task || !changes || !Object.keys(changes).length) return;
        setPending(prev => {
            const n = new Map(prev);
            n.set(task.id, { ...(n.get(task.id) || {}), ...changes });
            return n;
        });
        try {
            if (task.isAttributeTask) {
                await serialWrite(() => rewriteAttrTokens(task, changes));
                await reload();
            } else {
                const res = await serialWrite(() => rewriteTaskTokens(task, changes, task.text));
                if (res && res.matched === false) await reload();   // line moved/edited: resync
                else await reloadNote(task.noteId);
            }
        } catch (err) {
            console.error('writeTask:', err);
            alert(`Couldn't update the task line: ${err.message || err}`);
            await reload();
        } finally {
            setPending(prev => { const n = new Map(prev); n.delete(task.id); return n; });
        }
    }, [serialWrite, reload, reloadNote]);

    /* Close a one-off task (mode 'done' | 'cancel'). The card is marked
       "closing" (faded, unclickable) but kept in its slot until the note write
       finishes; only then is it removed and the cards below move up. */
    const closeTask = useCallback(async (task, mode) => {
        setClosingIds(prev => new Set(prev).add(task.id));
        const dropFromBoard = () => {
            unsettlePointer();
            setAllTasks(prev => prev.filter(t => t.id !== task.id));
        };
        try {
            if (task.isAttributeTask) {
                await serialWrite(() => markAttributeTaskDone(task, mode === 'cancel' ? 'cancelled' : 'done'));
                dropFromBoard();
            } else {
                const res = await serialWrite(() => markTaskDone(task, theme.colorDoneText, task.text, mode));
                dropFromBoard();
                if (res && res.matched === false) await reload();
                else await reloadNote(task.noteId);
            }
        } catch (err) {
            console.error(`${mode === 'cancel' ? 'cancelTask' : 'markDone'}:`, err);
            alert(`${mode === 'cancel' ? 'Cancel' : 'Mark done'} failed: ${err.message || err}`);
            await reload();
        } finally {
            setClosingIds(prev => { const n = new Set(prev); n.delete(task.id); return n; });
        }
    }, [reload, reloadNote, theme, serialWrite]);

    /* Mark done: recurring → write the next due date (and reset progress);
       one-off → closeTask. */
    const markDone = useCallback(async (task) => {
        if (task.interval) {
            unsettlePointer();   // the card moves away at once
            const next = nextRecurDate(task.isoDate, task.interval, toLocalIsoDate(todayBase()));
            await writeTask(task, task.progress ? { date: next, progress: null } : { date: next });
            return;
        }
        await closeTask(task, 'done');
    }, [closeTask, writeTask]);

    const cancelTask = useCallback(async (task) => {
        await closeTask(task, 'cancel');
    }, [closeTask]);

    /* Overdue badge ×: keep the task, remove its date (back to Backlog). */
    const dismissOverdue = useCallback((task) => {
        writeTask(task, { date: null });
    }, [writeTask]);

    const capture = useCallback(async (rawText) => {
        setCapturing(true);
        try {
            const dailyNote = await appendTodoToToday(rawText);
            if (dailyNote && dailyNote.noteId) await reloadNote(dailyNote.noteId);
            else await reload();
        } catch (err) {
            console.error('capture:', err);
            alert(`Capture failed: ${err.message || err}`);
        } finally {
            setCapturing(false);
        }
    }, [reload, reloadNote]);

    /* Progress bar click → [n%] in the line (0 removes it). */
    const setProgress = useCallback((task, value) => {
        const v = Math.max(0, Math.min(100, Math.round(value)));
        writeTask(task, { progress: v || null });
    }, [writeTask]);

    const setPriority = useCallback((task, prio) => {
        setContextMenu(null);
        if ((task.priority || null) === (prio || null)) return;
        writeTask(task, { priority: prio || null });
    }, [writeTask]);

    /* Drag */
    const onCardDragStart = useCallback((task, e) => {
        dragState.current.id = task.id;
        dragState.current.dragMoved = true;
        dragState.current.dragEndedAt = 0;
        e.dataTransfer.effectAllowed = 'move';
        setTimeout(() => {
            const el = e.target.closest('.pl-task');
            if (el) el.classList.add('dragging');
        }, 0);
    }, []);

    const onCardDragEnd = useCallback((e) => {
        const el = e.target.closest('.pl-task');
        if (el) el.classList.remove('dragging');
        setInsertMarker({ col: null, beforeId: null });
        dragState.current.id = null;
        dragState.current.insertBeforeId = null;
        // Record when the drag ended; the synthetic click some browsers fire
        // right after a drop is suppressed only within a tight window.
        dragState.current.dragMoved = true;
        dragState.current.dragEndedAt = Date.now();
    }, []);

    const justDragged = useCallback(() => {
        if (!dragState.current.dragMoved) return false;
        const since = Date.now() - (dragState.current.dragEndedAt || 0);
        if (since <= 120) return true;
        dragState.current.dragMoved = false;
        return false;
    }, []);

    const onZoneDragOver = useCallback((col, e) => {
        e.preventDefault();
        const zone = e.currentTarget;
        zone.classList.add('drag-over');
        const cards = Array.from(zone.querySelectorAll('.pl-task:not(.dragging)'));
        let beforeId = '__end__';
        for (const card of cards) {
            const rect = card.getBoundingClientRect();
            if (e.clientY < rect.top + rect.height / 2) {
                beforeId = card.dataset.taskId;
                break;
            }
        }
        dragState.current.insertBeforeId = beforeId;
        setInsertMarker(prev =>
            (prev.col === col && prev.beforeId === beforeId) ? prev : { col, beforeId }
        );
    }, []);

    const onZoneDragLeave = useCallback((e) => {
        const zone = e.currentTarget;
        if (!zone.contains(e.relatedTarget)) {
            zone.classList.remove('drag-over');
            setInsertMarker({ col: null, beforeId: null });
        }
    }, []);

    const filtersRef = useRef(filters);
    useEffect(() => { filtersRef.current = filters; }, [filters]);

    /* Drop: the column sets the day (Backlog = no date); the slot sets the
       priority — dropped under a card it takes that card's priority, dropped at
       the very top of a column it becomes !1. Dropping at the end of another
       column keeps the card's own priority. */
    const onZoneDrop = useCallback((col, e) => {
        e.preventDefault();
        const zone = e.currentTarget;
        zone.classList.remove('drag-over');
        const id = dragState.current.id;
        const insertBefore = dragState.current.insertBeforeId;
        setInsertMarker({ col: null, beforeId: null });
        if (!id) return;
        const task = viewTasksRef.current.find(t => t.id === id);
        if (!task) return;

        const todayIso = toLocalIsoDate(todayBase());
        const visible = applyFilters(viewTasksRef.current, filtersRef.current);
        const colTasks = (col === 'backlog' ? getBacklog(visible, todayIso) : getDayTasks(visible, col))
            .filter(t => t.id !== id);
        const inBacklogNow = !task.isoDate || task.isoDate < todayIso;
        const sameColumn = col === 'backlog' ? inBacklogNow : task.isoDate === col;

        const changes = {};
        const targetDate = col === 'backlog' ? null : col;
        if (col === 'backlog' ? !!task.isoDate : task.isoDate !== col) changes.date = targetDate;

        let prio;   // undefined = leave as is
        if (insertBefore && insertBefore !== '__end__') {
            const idx = colTasks.findIndex(t => t.id === insertBefore);
            if (idx === 0) prio = 1;
            else if (idx > 0) prio = colTasks[idx - 1].priority || null;
        } else if (sameColumn && colTasks.length) {
            prio = colTasks[colTasks.length - 1].priority || null;
        }
        if (prio !== undefined && prio !== (task.priority || null)) changes.priority = prio;

        writeTask(task, changes);
    }, [writeTask]);

    /* Resize */
    const backlogWidthRef = useRef(backlogWidth);
    useEffect(() => { backlogWidthRef.current = backlogWidth; }, [backlogWidth]);

    const onResizeStart = useCallback((e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startWidth = backlogWidth;
        setIsResizing(true);
        document.body.classList.add('pl-resizing');
        const onMove = (ev) => {
            let w = startWidth + (ev.clientX - startX);
            if (w < BACKLOG_WIDTH_MIN) w = BACKLOG_WIDTH_MIN;
            if (w > BACKLOG_WIDTH_MAX) w = BACKLOG_WIDTH_MAX;
            setBacklogWidth(w);
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            setIsResizing(false);
            document.body.classList.remove('pl-resizing');
            savePrefs({ backlogWidth: Math.round(backlogWidthRef.current) });
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }, [backlogWidth]);

    const jumpToScheduledDate = useCallback((iso) => {
        if (!iso) return;
        if (viewMode === VIEW_MODES.DAY) setDayOffset(dayOffsetForIso(iso));
        else setWeekOffset(weekOffsetForIso(iso));
    }, [viewMode]);

    const moveTaskFromMenu = useCallback((task, targetIso) => {
        setContextMenu(null);
        if (targetIso) jumpToScheduledDate(targetIso);
        if ((task.isoDate || null) === (targetIso || null)) return;
        writeTask(task, { date: targetIso || null });
    }, [jumpToScheduledDate, writeTask]);

    const openCardContextMenu = useCallback((task, e) => {
        e.preventDefault();
        e.stopPropagation();
        if (justDragged()) return;
        const EST_W = 210, EST_H = 300;
        const x = Math.min(e.clientX, Math.max(8, window.innerWidth - EST_W - 8));
        const y = Math.min(e.clientY, Math.max(8, window.innerHeight - EST_H - 8));
        setContextMenu({ task, x, y, rawX: e.clientX, rawY: e.clientY });
    }, [justDragged]);

    useEffect(() => {
        if (!contextMenu || !contextMenuRef.current) return;
        const rect = contextMenuRef.current.getBoundingClientRect();
        const rawX = contextMenu.rawX != null ? contextMenu.rawX : contextMenu.x;
        const rawY = contextMenu.rawY != null ? contextMenu.rawY : contextMenu.y;
        const x = Math.min(rawX, Math.max(8, window.innerWidth - rect.width - 8));
        const y = Math.min(rawY, Math.max(8, window.innerHeight - rect.height - 8));
        if (Math.abs(x - contextMenu.x) > 1 || Math.abs(y - contextMenu.y) > 1) {
            setContextMenu(prev => (prev ? { ...prev, x, y } : prev));
        }
        // eslint-disable-next-line
    }, [contextMenu && contextMenu.task, contextMenu && contextMenu.rawX, contextMenu && contextMenu.rawY]);

    useEffect(() => {
        if (!contextMenu) return;
        const close = () => setContextMenu(null);
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        document.addEventListener('mousedown', close);
        document.addEventListener('scroll', close, true);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('scroll', close, true);
            document.removeEventListener('keydown', onKey);
        };
    }, [contextMenu]);

    /* Plain click opens the task's note in ONE side split, reused across clicks:
       the first click opens a split and remembers its context id; later clicks
       point that same split at the new note (as long as it's still open and in
       the same tab as the planner). Ctrl/Cmd/Shift/middle-click opens a new tab. */
    const previewNtxId = useRef(null);
    const onCardClick = useCallback(async (task, e) => {
        if (e && (e.defaultPrevented || (e.button !== 0 && e.button !== 1))) return;
        if (justDragged()) return;
        const wantsNewTab = e && (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1);
        try {
            if (wantsNewTab) {
                await api.openTabWithNote(task.noteId, true);
                return;
            }
            const tm = window.glob && window.glob.appContext && window.glob.appContext.tabManager;
            if (tm && Array.isArray(tm.noteContexts)) {
                const active = tm.getActiveContext && tm.getActiveContext();
                const activeMain = active && active.getMainContext ? active.getMainContext().ntxId : null;
                const existing = previewNtxId.current
                    && tm.noteContexts.find(c => c.ntxId === previewNtxId.current);
                const sameTab = existing && existing.getMainContext
                    && existing.getMainContext().ntxId === activeMain
                    // never retarget the pane that shows the planner itself
                    && ![api.startNote && api.startNote.noteId, api.currentNote && api.currentNote.noteId]
                        .includes(existing.noteId);
                if (existing && sameTab) {
                    await existing.setNote(task.noteId);
                    if (tm.activateNoteContext) await tm.activateNoteContext(existing.ntxId);
                    flashTaskLine(existing.ntxId, task);
                    return;
                }
                const before = new Set(tm.noteContexts.map(c => c.ntxId));
                await api.openSplitWithNote(task.noteId, true);
                for (let i = 0; i < 20; i++) {
                    const created = tm.noteContexts.find(c => !before.has(c.ntxId));
                    if (created) { previewNtxId.current = created.ntxId; break; }
                    await new Promise(r => setTimeout(r, 50));
                }
                flashTaskLine(previewNtxId.current, task);
                return;
            }
            await api.openSplitWithNote(task.noteId, true);
        } catch (err) {
            console.error('open failed, falling back:', err);
            activateNote(task.noteId);
        }
    }, [justDragged]);

    const requestClearVisible = useCallback((e, visibleKeys, scopeLabel) => {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        setPendingClear({ keys: Array.from(visibleKeys), scopeLabel });
    }, []);

    /* Clear the visible days: every task on them goes back to the Backlog —
       its @date is removed from the line (or label value). */
    const confirmClearVisible = useCallback(async () => {
        if (!pendingClear) return;
        const keys = new Set(pendingClear.keys);
        const affected = viewTasksRef.current.filter(t => t.isoDate && keys.has(t.isoDate));
        setPendingClear(null);
        unsettlePointer();
        await Promise.all(affected.map(t => writeTask(t, { date: null })));
    }, [pendingClear, writeTask]);

    const cancelClearVisible = useCallback(() => setPendingClear(null), []);

    /* One-time migration from the legacy #plannerdata / #plannerConfig notes. */
    const runMigration = useCallback(async () => {
        if (!migration || !legacy) return;
        setMigration(m => ({ ...m, running: true, done: 0 }));
        let done = 0;
        let failed = 0;
        for (const { task, ch } of migration.items) {
            try {
                const res = await serialWrite(() => task.isAttributeTask
                    ? rewriteAttrTokens(task, ch)
                    : rewriteTaskTokens(task, ch, task.text));
                if (res && res.ok === false) failed++;
            } catch (err) {
                console.error('migration item failed:', task.id, err);
                failed++;
            }
            done++;
            setMigration(m => ({ ...m, done }));
        }
        const d = legacy.data || {};
        const prefPatch = {};
        if (isValidMode(d._viewMode)) { prefPatch.viewMode = d._viewMode; setViewMode(d._viewMode); }
        if (d._filters) {
            prefPatch.filters = d._filters;
            setFilters({ kinds: new Set(d._filters.kinds || []), tags: new Set(d._filters.tags || []), tagMode: d._filters.tagMode === 'OR' ? 'OR' : 'AND' });
        }
        if (typeof d._backlogWidth === 'number') { prefPatch.backlogWidth = d._backlogWidth; setBacklogWidth(d._backlogWidth); }
        savePrefs(prefPatch);
        try {
            await retireLegacyNotes(plannerNoteId, legacy.stateNoteId, legacy.configNoteId, config);
        } catch (err) {
            console.error('retire legacy notes:', err);
            alert(`Lines were migrated, but retiring the old state notes failed: ${err.message || err}`);
        }
        setLegacy(null);
        setMigration(failed ? { items: [], orphans: 0, failed, finished: true } : null);
        await reload();
    }, [migration, legacy, serialWrite, config, reload]);

    /* Derived */
    const mobile = useMobile();
    const weekCols = useMemo(() => getWeekCols(weekOffset), [weekOffset]);
    const dayCol = useMemo(() => getDayCol(dayOffset), [dayOffset]);
    const visibleDateCols = useMemo(() => {
        if (mobile) return weekCols;                       // phones: every day of the week as a tab
        if (viewMode === VIEW_MODES.DAY) return [dayCol];
        if (viewMode === VIEW_MODES.WORK) return weekCols.slice(0, 5);
        return weekCols;
    }, [viewMode, weekCols, dayCol, mobile]);
    const wkLabel = useMemo(() => weekLabel(visibleDateCols), [visibleDateCols]);
    const visibleKeys = useMemo(() => new Set(visibleDateCols.map(c => c.key)), [visibleDateCols]);
    const isCurrentRange = (viewMode === VIEW_MODES.DAY && !mobile) ? dayOffset === 0 : weekOffset === 0;
    const clearScopeLabel = mobile ? 'week' : viewMode === VIEW_MODES.DAY ? 'day' : (viewMode === VIEW_MODES.WORK ? 'workweek' : 'week');

    const filteredTasks = useMemo(() => applyFilters(viewTasks, filters), [viewTasks, filters]);

    const total = filteredTasks.length;
    const planned = filteredTasks.filter(t => t.isoDate && visibleKeys.has(t.isoDate)).length;
    const todayIso = toLocalIsoDate(todayBase());
    const backlog = useMemo(() => getBacklog(filteredTasks, todayIso), [filteredTasks, todayIso]);
    const overdueCount = backlog.reduce((n, t) => n + (t.isOverdue ? 1 : 0), 0);
    const unplannedCount = backlog.length - overdueCount;
    const subtreeCount = (config.subtrees || []).length;
    const backlogLabel = overdueCount > 0
        ? `${unplannedCount} unplanned · ${overdueCount} overdue`
        : `${unplannedCount} unplanned`;

    const allCols = [
        { key: 'backlog', label: 'Backlog', dateStr: backlogLabel, isToday: false, isBacklog: true },
        ...visibleDateCols.map(c => ({ ...c, isBacklog: false })),
    ];

    const moveDateRange = useCallback((delta) => {
        if (viewMode === VIEW_MODES.DAY && !mobile) setDayOffset(d => d + delta);
        else setWeekOffset(w => w + delta);
    }, [viewMode, mobile]);

    /* Phones show one column: the chosen tab if it's in view, else today, else the first day. */
    const shownMobileKey = (() => {
        if (mobileTab && allCols.some(c => c.key === mobileTab)) return mobileTab;
        const today = allCols.find(c => c.isToday);
        return today ? today.key : (allCols[1] || allCols[0]).key;
    })();

    const jumpToToday = useCallback(() => { setWeekOffset(0); setDayOffset(0); setMobileTab(null); }, []);

    if (loading && allTasks.length === 0) {
        return <div style={{ padding: '24px', color: theme.textMuted }}>Loading…</div>;
    }
    if (error) {
        return <div style={{ padding: '24px', color: '#c34' }}>✗ {error}</div>;
    }

    const clearAffected = pendingClear
        ? viewTasks.filter(t => t.isoDate && new Set(pendingClear.keys).has(t.isoDate))
        : [];

    return (
        <div class={`pl-root${mobile ? ' mobile' : ''}`}>
            {migration && !migration.finished && (
                <div class="pl-migrate">
                    <div class="pl-migrate-text">
                        <b>Older planner state found.</b>{' '}
                        {migration.items.length
                            ? `Migrating writes ${migration.items.length} task line${migration.items.length === 1 ? '' : 's'} (dates/progress the old board kept separately), `
                            : 'Every task line already matches the old board, so no lines need changing. Migrating '}
                        moves your settings onto the planner note and retires the two old state notes (archived and renamed, not deleted).
                        {migration.orphans ? ` ${migration.orphans} old entr${migration.orphans === 1 ? 'y has' : 'ies have'} no task any more and will be dropped.` : ''}
                        {migration.running && ` Working… ${migration.done}/${migration.items.length}`}
                    </div>
                    <div class="pl-migrate-actions">
                        {migration.items.length > 0 && (
                            <button class="pl-btn muted" disabled={migration.running}
                                onClick={() => setMigration(m => ({ ...m, open: !m.open }))}>
                                {migration.open ? 'Hide details' : 'Show details'}
                            </button>
                        )}
                        <button class="pl-btn" disabled={migration.running} onClick={runMigration}>Migrate</button>
                    </div>
                    {migration.open && (
                        <div class="pl-migrate-list">
                            {migration.items.map(({ task, ch }) => (
                                <div class="pl-migrate-row" key={task.id}>
                                    <span class="pl-migrate-change">{describeChanges(ch)}</span>
                                    <span class="pl-migrate-task">{task.kind} {task.text}</span>
                                    <span class="pl-migrate-note">{task.isAttributeTask ? '📌 note label' : task.noteTitle}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
            {migration && migration.finished && (
                <div class="pl-migrate">
                    <div class="pl-migrate-text">
                        Migration finished, but {migration.failed} line{migration.failed === 1 ? '' : 's'} couldn't be found
                        (edited meanwhile?) — check those tasks' dates by hand. The browser console lists them.
                    </div>
                    <div class="pl-migrate-actions">
                        <button class="pl-btn muted" onClick={() => setMigration(null)}>OK</button>
                    </div>
                </div>
            )}

            <div class="pl-header">
                {!mobile && <span style={{ fontSize: '18px', fontWeight: 700 }}>Planner</span>}
                <button class="pl-btn icon" onClick={() => moveDateRange(-1)}
                    title={viewMode === VIEW_MODES.DAY ? 'Previous day' : 'Previous week'}>‹</button>
                <span style={{ fontSize: '16px', color: theme.textMuted, whiteSpace: 'nowrap' }}>{wkLabel}</span>
                <button class="pl-btn icon" onClick={() => moveDateRange(1)}
                    title={viewMode === VIEW_MODES.DAY ? 'Next day' : 'Next week'}>›</button>
                {!mobile && <div class="pl-view-toggle" title="Choose planner date columns">
                    <button class={`pl-view-btn${viewMode === VIEW_MODES.WEEK ? ' active' : ''}`}
                        onClick={() => setViewMode(VIEW_MODES.WEEK)} title="Show Monday to Sunday">Week</button>
                    <button class={`pl-view-btn${viewMode === VIEW_MODES.WORK ? ' active' : ''}`}
                        onClick={() => setViewMode(VIEW_MODES.WORK)} title="Show Monday to Friday">Work</button>
                    <button class={`pl-view-btn${viewMode === VIEW_MODES.DAY ? ' active' : ''}`}
                        onClick={() => setViewMode(VIEW_MODES.DAY)} title="Show one day">Day</button>
                </div>}
                {!isCurrentRange && (
                    <button class="pl-btn muted" onClick={jumpToToday}>today</button>
                )}
                {!mobile && (
                    <span style={{ fontSize: '14px', color: theme.textMuted, marginLeft: 'auto' }}>
                        {planned}/{total} planned
                    </span>
                )}
                {mobile && <span style={{ marginLeft: 'auto' }} />}
                <button class="pl-btn muted" onClick={(e) => requestClearVisible(e, visibleKeys, clearScopeLabel)}
                    title={`Clear this ${clearScopeLabel}`}>↺</button>
                <button class="pl-btn muted" onClick={reload} disabled={includeEmpty}
                    title={includeEmpty ? 'Include mode is empty — add a subtree to scan' : 'Reload tasks'}>⟳</button>
                <button class={`pl-btn muted${showConfig ? ' active' : ''}`} onClick={() => setShowConfig(s => !s)}
                    title="Configure scope (include/exclude subtrees)">
                    ⚙
                    {subtreeCount > 0 && (
                        <span class="pl-badge">{config.mode === 'include' ? '+' : '−'}{subtreeCount}</span>
                    )}
                </button>
                <FilterDropdown allTasks={viewTasks} filters={filters} onChange={setFilters} overrides={colorOverrides} />
            </div>

            {contextMenu && (
                <div
                    class="pl-context-menu"
                    ref={contextMenuRef}
                    style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
                >
                    <div class="pl-context-title" title={contextMenu.task.text}>Move task</div>
                    <button class="pl-context-item" onClick={() => moveTaskFromMenu(contextMenu.task, relativeIsoDate(0))}>Today</button>
                    <button class="pl-context-item" onClick={() => moveTaskFromMenu(contextMenu.task, relativeIsoDate(1))}>Tomorrow</button>
                    <button class="pl-context-item" onClick={() => moveTaskFromMenu(contextMenu.task, relativeIsoDate(7, contextMenu.task.isoDate && contextMenu.task.isoDate > todayIso ? contextMenu.task.isoDate : null))}>+1 week</button>
                    <div class="pl-context-sep" />
                    <input
                        class="pl-context-date"
                        type="date"
                        value={contextMenu.task.isoDate || toLocalIsoDate(todayBase())}
                        title="Pick a date"
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => e.target.value && moveTaskFromMenu(contextMenu.task, e.target.value)}
                    />
                    <div class="pl-context-sep" />
                    <button class="pl-context-item" onClick={() => moveTaskFromMenu(contextMenu.task, null)}>Backlog</button>
                    <div class="pl-context-sep" />
                    <div class="pl-context-title">Priority</div>
                    <div class="pl-context-prio">
                        {[1, 2, 3].map(p => (
                            <button key={p}
                                class={`pl-prio-btn pl-prio-${p}${contextMenu.task.priority === p ? ' active' : ''}`}
                                title={describeToken(`!${p}`)}
                                onClick={() => setPriority(contextMenu.task, p)}>!{p}</button>
                        ))}
                        <button class={`pl-prio-btn none${!contextMenu.task.priority ? ' active' : ''}`}
                            title="No priority" onClick={() => setPriority(contextMenu.task, null)}>none</button>
                    </div>
                </div>
            )}

            {pendingClear && (
                <div class="pl-confirm-overlay" onClick={cancelClearVisible} onMouseDown={(e) => e.stopPropagation()}>
                    <div class="pl-confirm-dialog" onClick={(e) => e.stopPropagation()}>
                        <div class="pl-confirm-title">Clear this {pendingClear.scopeLabel}?</div>
                        <div class="pl-confirm-body">
                            {clearAffected.length
                                ? `Moves ${clearAffected.length} task${clearAffected.length === 1 ? '' : 's'} back to the Backlog by removing ${clearAffected.length === 1 ? 'its' : 'their'} @date from your notes. Nothing is deleted.`
                                : 'Nothing is scheduled on these days.'}
                        </div>
                        <div class="pl-confirm-actions">
                            <button class="pl-btn muted" onClick={cancelClearVisible}>Cancel</button>
                            <button class="pl-btn danger" onClick={confirmClearVisible} disabled={!clearAffected.length}>Clear</button>
                        </div>
                    </div>
                </div>
            )}

            {showConfig && <ConfigPanel config={config} onChange={setConfig} />}

            <CapturePanel onCapture={capture} working={capturing} />

            {mobile && (
                <div class="pl-tabs">
                    {allCols.map(col => {
                        const n = col.isBacklog ? backlog.length : getDayTasks(filteredTasks, col.key).length;
                        const cls = ['pl-tab', col.isToday ? 'today' : '', col.key === shownMobileKey ? 'active' : ''].filter(Boolean).join(' ');
                        return (
                            <button key={col.key} class={cls} onClick={() => setMobileTab(col.key)}>
                                <span class="pl-tab-name">{col.isBacklog ? 'Backlog' : col.label}</span>
                                <span class="pl-tab-count">
                                    {col.isBacklog
                                        ? (overdueCount ? <span class="pl-tab-over">{overdueCount}⚠ </span> : null)
                                        : <span>{col.dateStr} · </span>}
                                    {n}
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}

            <div class="pl-board">
                {(mobile ? allCols.filter(c => c.key === shownMobileKey) : allCols).map(col => {
                    const tasks = col.isBacklog ? backlog : getDayTasks(filteredTasks, col.key);
                    let widthStyle;
                    if (col.isBacklog) {
                        widthStyle = mobile
                            ? {}
                            : { width: `${backlogWidth}px`, flex: `0 0 ${backlogWidth}px` };
                    } else {
                        widthStyle = mobile
                            ? {}
                            : { flex: '1 1 0', minWidth: viewMode === VIEW_MODES.DAY ? '260px' : '120px' };
                    }
                    const marker = insertMarker.col === col.key ? insertMarker.beforeId : null;
                    return (
                        <Column
                            key={col.key}
                            col={col}
                            tasks={tasks}
                            mobile={mobile}
                            isResizing={col.isBacklog && isResizing}
                            widthStyle={widthStyle}
                            overrides={colorOverrides}
                            closingIds={closingIds}
                            insertMarkerBeforeId={marker}
                            onCardClick={onCardClick}
                            onCardContextMenu={openCardContextMenu}
                            onCardMarkDone={markDone}
                            onCardCancel={cancelTask}
                            onCardSetProgress={setProgress}
                            onCardDismissOverdue={dismissOverdue}
                            onCardDragStart={onCardDragStart}
                            onCardDragEnd={onCardDragEnd}
                            onDragOver={(e) => onZoneDragOver(col.key, e)}
                            onDragLeave={onZoneDragLeave}
                            onDrop={(e) => onZoneDrop(col.key, e)}
                            onResizeStart={onResizeStart}
                        />
                    );
                })}
            </div>
        </div>
    );
}

function useMobile() {
    const [mobile, setMobile] = useState(() => window.innerWidth < 700);
    useEffect(() => {
        let t = null;
        const onResize = () => {
            clearTimeout(t);
            t = setTimeout(() => setMobile(window.innerWidth < 700), 150);
        };
        window.addEventListener('resize', onResize);
        return () => { window.removeEventListener('resize', onResize); clearTimeout(t); };
    }, []);
    return mobile;
}

export default PlannerApp;