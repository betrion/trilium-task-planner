/*
 * Trilium Task Planner — in-note highlighter
 * © 2026 betrion. Companion to the planner derived from Paulo van
 * Breugel's Trilium weekly task planner (https://github.com/ecodiv/Trilium_scripts).
 * Licensed under the GNU General Public License v3.0 (see LICENSE).
 */

// Task Prefix Highlighter (+ kind menu, date menu, close stamps, toolbar count)
//
// Read mode  : wraps the prefix word in <code class="task-prefix"> (chip)
// Both modes : data-task-kind on each task paragraph — edit-mode left border,
//              CANCELLED strikethrough
// Both modes : click the prefix → kind menu (TODO / CHECK / … / DONE / CANCELLED,
//              plus "Schedule…"). DONE/CANCELLED add a "✓ YYYY-MM-DD" /
//              "✕ YYYY-MM-DD" close stamp; reopening removes it.
// Both modes : @date tokens coloured (overdue red / today orange / future blue)
//              via the CSS Highlight API (no DOM changes, safe in the editor).
//              Click a date → reschedule menu.
// Toolbar    : the "Weekly Planner" launcher shows "N today · M overdue".
//
// Edit mode writes through the CKEditor model (undoable). Read-only mode
// rewrites the saved note HTML via the backend, locating the line by position
// and verifying its text first. Both keep #plannerdata in step: the planner
// ignores @date text once a task is scheduled, and task ids embed the kind and
// first 48 chars, so rescheduling / kind changes re-key or re-date the entry.

const PREFIXES = ['TODO', 'CHECK', 'DEFER', 'IDEA', 'TOREAD', 'EMAIL', 'DONE', 'CANCELLED'];
const MENU_ORDER = ['TODO', 'CHECK', 'DEFER', 'IDEA', 'TOREAD', 'EMAIL', 'DONE', 'CANCELLED'];
const CLOSED = ['DONE', 'CANCELLED'];
const PLANNER_KINDS = ['TODO', 'IDEA', 'CHECK', 'TOREAD', 'DEFER', 'EMAIL'];
const DONE_COLOR = '#cfcfcf';            // keep in sync with planner's wp_color_done_text
const LAUNCHER_ICON = 'bx-task';         // icon class of the Weekly Planner launcher
const STAMP_RE = /\s*[✓✕]\s?\d{4}-\d{2}-\d{2}\s*$/;
const BLOCK_TAGS = /^(UL|OL|P|DIV|TABLE|FIGURE|PRE|BLOCKQUOTE|SECTION|H[1-6])$/;
const WEEKDAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* ── Date helpers (same semantics as planner.jsx) ───────────────────── */

function localIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayDate() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function todayIso() { return localIso(todayDate()); }
function addDays(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + n);
    return localIso(dt);
}
function resolveToken(token) {
    if (!token) return null;
    const t = token.toLowerCase();
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    const base = todayDate();
    if (t === 'today') return localIso(base);
    if (t === 'tomorrow') return addDays(localIso(base), 1);
    if (t in WEEKDAYS) {
        let delta = WEEKDAYS[t] - base.getDay();
        if (delta < 0) delta += 7;
        return addDays(localIso(base), delta);
    }
    return null;
}
function prettyIso(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return `${DAY_NAMES[dt.getDay()]} ${d} ${MONTHS[m - 1]}`;
}

/* ── Planner task id (mirrors flattenGroups in planner.jsx) ─────────── */

function slugOf(text) {
    return text
        .replace(/(^|\s)~\d+[dw](?=\s|$)/g, ' ')
        .trim()
        .replace(/\s+/g, '_')
        .slice(0, 48);
}
function plannerId(noteId, kind, text) {
    return `${noteId}::${kind}::${slugOf(text)}`;
}
const collapse = s => (s || '').replace(/\s+/g, ' ').trim();

// Task body text as the planner sees it: text after the prefix, up to the
// first <br>, excluding nested lists and the read-mode chip.
function blockTaskText(block, kind) {
    let out = '';
    const walk = (node) => {
        for (const n of node.childNodes) {
            if (n.nodeType === 3) { out += n.textContent; continue; }
            if (n.nodeType !== 1) continue;
            if (n.tagName === 'BR') return true;
            if (n.tagName === 'UL' || n.tagName === 'OL') continue;
            if (n.matches && n.matches('code.task-prefix')) continue;
            if (walk(n)) return true;
        }
        return false;
    };
    walk(block);
    let t = out.replace(/^\s+/, '');
    if (kind && t.startsWith(kind)) t = t.slice(kind.length);
    return collapse(t);
}

/* ── Generic DOM helpers ───────────────────────────────────────────── */

function textNodesOf(el, docRef) {
    const d = docRef || document;
    const walker = d.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
        acceptNode: n => n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    });
    const list = [];
    let n;
    while ((n = walker.nextNode())) list.push(n);
    return list;
}
function firstTextNode(el, docRef) { return textNodesOf(el, docRef)[0] || null; }

// True if el sits inside a nested list belonging to block (leave those alone).
function inNestedList(el, block) {
    const l = el.parentElement && el.parentElement.closest('ul, ol');
    return !!(l && block.contains(l) && l !== block);
}
// Text nodes of the block's own line (not nested list items).
function ownTextNodes(block, docRef) {
    return textNodesOf(block, docRef).filter(n => !inNestedList(n, block));
}

/* ── Highlight: chips + data-task-kind ─────────────────────────────── */

function highlight(area) {
    const inEditor = area.getAttribute('contenteditable') === 'true';

    area.querySelectorAll('p, li').forEach(p => {
        // Read mode: the chip already replaced the prefix text, so trust it
        const existing = !inEditor && p.querySelector(':scope > code.task-prefix');
        const text = p.textContent.trimStart();
        const kind = existing
            ? existing.textContent
            : PREFIXES.find(k => text === k || text.startsWith(k + ' '));

        const want = kind ? kind.toLowerCase() : null;
        if (p.getAttribute('data-task-kind') !== want) {
            want ? p.setAttribute('data-task-kind', want) : p.removeAttribute('data-task-kind');
        }
        if (inEditor || !kind || existing) return;

        // Strip the prefix from the first text node only, so links and other
        // markup inside planner spans (<span style=…><s>…</s></span>) survive.
        const tn = firstTextNode(p);
        if (!tn || !tn.textContent.trimStart().startsWith(kind)) return;
        tn.textContent = tn.textContent.trimStart().slice(kind.length).replace(/^\s+/, '');

        const code = document.createElement('code');
        code.className = 'task-prefix';
        code.setAttribute('data-kind', kind.toLowerCase());
        code.textContent = kind;
        p.insertBefore(code, p.firstChild);
    });
}

/* ── @date colouring (CSS Highlight API) ───────────────────────────── */

const HL_OK = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';
const dateHits = new Map();   // area -> [{ range, block, node, start, end, token, bucket }]

function rebuildHighlights() {
    if (!HL_OK) return;
    const sets = { overdue: new Highlight(), today: new Highlight(), future: new Highlight() };
    for (const [area, hits] of dateHits) {
        if (!area.isConnected) { dateHits.delete(area); continue; }
        hits.forEach(h => sets[h.bucket].add(h.range));
    }
    for (const b in sets) CSS.highlights.set(`task-date-${b}`, sets[b]);
}

function colourDates(area) {
    const hits = [];
    const t = todayIso();
    area.querySelectorAll('[data-task-kind]').forEach(block => {
        const k = block.getAttribute('data-task-kind');
        if (k === 'done' || k === 'cancelled') return;
        for (const node of ownTextNodes(block)) {
            const re = /(^|\s)@(\S+)/g;
            let m;
            while ((m = re.exec(node.textContent)) !== null) {
                const iso = resolveToken(m[2]);
                if (!iso) continue;
                const start = m.index + m[1].length;
                const end = start + 1 + m[2].length;
                const range = document.createRange();
                range.setStart(node, start);
                range.setEnd(node, end);
                hits.push({
                    range, block, node, start, end, token: m[2],
                    bucket: iso < t ? 'overdue' : iso === t ? 'today' : 'future',
                });
            }
        }
    });
    dateHits.set(area, hits);
    rebuildHighlights();
}

function dateHitAt(area, e) {
    const hits = dateHits.get(area) || [];
    for (const h of hits) {
        if (!h.node.isConnected) continue;
        for (const r of h.range.getClientRects()) {
            if (e.clientX >= r.left - 1 && e.clientX <= r.right + 1 &&
                e.clientY >= r.top - 1 && e.clientY <= r.bottom + 1) return h;
        }
    }
    return null;
}

/* ── Prefix hit test (edit mode: prefix is plain text) ─────────────── */

function prefixHit(area, e) {
    if (area.getAttribute('contenteditable') !== 'true') return null;
    const block = e.target && e.target.closest && e.target.closest('p, li');
    if (!block || !area.contains(block)) return null;
    const kindAttr = block.getAttribute('data-task-kind');
    if (!kindAttr) return null;
    const kind = kindAttr.toUpperCase();
    const tn = firstTextNode(block);
    if (!tn) return null;
    const lead = tn.textContent.length - tn.textContent.trimStart().length;
    if (!tn.textContent.startsWith(kind, lead)) return null;
    const r = document.createRange();
    r.setStart(tn, lead);
    r.setEnd(tn, lead + kind.length);
    const rect = r.getBoundingClientRect();
    const pad = 2;
    if (e.clientX < rect.left - pad || e.clientX > rect.right + pad ||
        e.clientY < rect.top - pad || e.clientY > rect.bottom + pad) return null;
    return { kind, block, tn, lead, rect };
}

/* ── #plannerdata sync ─────────────────────────────────────────────── */

// Move/re-date/remove a planner entry.
//   newId null      → task closed: drop entry, order, progress
//   date undefined  → keep the old scheduled date under newId
//   date null       → unschedule (back to Backlog)
//   date 'YYYY-MM-DD' → schedule to that day
async function syncPlanner(oldId, newId, date) {
    if (!oldId) return;
    try {
        await api.runOnBackend((oldId, newId, date) => {
            const note = api.getNoteWithLabel('plannerdata');
            if (!note) return;
            let d;
            try { d = JSON.parse(note.getContent() || '{}'); } catch (e) { return; }
            const keep = date === '__keep__';
            const oldDate = d[oldId];
            const prog = d._progress ? d._progress[oldId] : undefined;
            delete d[oldId];
            if (d._order) {
                for (const k in d._order) d._order[k] = d._order[k].filter(x => x !== oldId);
            }
            if (d._progress) delete d._progress[oldId];
            if (newId) {
                const nd = keep ? oldDate : date;
                if (nd) d[newId] = nd; else delete d[newId];
                if (prog && d._progress) d._progress[newId] = prog;
            }
            note.setContent(JSON.stringify(d, null, 2));
        }, [oldId, newId || null, date === undefined ? '__keep__' : date]);
    } catch (err) {
        console.error('task planner sync:', err);
    }
    scheduleCountRefresh(500);
}

function activeNoteId() {
    const n = api.getActiveContextNote && api.getActiveContextNote();
    return n ? n.noteId : null;
}

/* ── Edit mode: CKEditor model operations ──────────────────────────── */

async function getEditor(area) {
    if (area.ckeditorInstance) return area.ckeditorInstance;
    try { return await api.getActiveContextTextEditor(); } catch (e) { return null; }
}

function modelPos(editor, node, off) {
    const vp = editor.editing.view.domConverter.domPositionToView(node, off);
    return vp ? editor.editing.mapper.toModelPosition(vp) : null;
}

// Model range of a trailing close stamp in the block's own text, if any.
function stampModelRange(editor, block) {
    const nodes = ownTextNodes(block);
    const last = nodes[nodes.length - 1];
    if (!last) return null;
    const m = last.textContent.match(STAMP_RE);
    if (!m) return null;
    const s = modelPos(editor, last, m.index);
    const e = modelPos(editor, last, last.textContent.length);
    return s && e ? { s, e } : null;
}

function setBlockAttr(editor, writer, block, key, value) {
    const ranges = editor.model.schema.getValidRanges([writer.createRangeIn(block)], key);
    for (const r of ranges) {
        value === null ? writer.removeAttribute(key, r) : writer.setAttribute(key, value, r);
    }
}

async function changeKindEditor(area, hit, newKind) {
    const editor = await getEditor(area);
    if (!editor) { api.showError && api.showError("Task kind: couldn't reach the editor"); return; }
    const oldKind = hit.kind;
    const noteId = activeNoteId();
    const text = blockTaskText(hit.block, oldKind);

    const start = modelPos(editor, hit.tn, hit.lead);
    const end = modelPos(editor, hit.tn, hit.lead + oldKind.length);
    if (!start || !end) return;
    const stamp = CLOSED.includes(oldKind) ? stampModelRange(editor, hit.block) : null;

    editor.model.change(writer => {
        const block = start.parent;
        // Later-in-block edits first so earlier positions stay valid.
        if (stamp) writer.remove(writer.createRange(stamp.s, stamp.e));
        if (CLOSED.includes(newKind)) {
            const mark = newKind === 'DONE' ? '✓' : '✕';
            writer.insertText(` ${mark} ${todayIso()}`, writer.createPositionAt(block, 'end'));
        }
        const node = start.textNode || start.nodeAfter;
        const attrs = node && node.getAttributes ? Object.fromEntries(node.getAttributes()) : {};
        writer.remove(writer.createRange(start, end));
        writer.insertText(newKind, attrs, start);

        // Mirror the planner: DONE = grey, CANCELLED = grey + strikethrough.
        if (CLOSED.includes(newKind)) {
            setBlockAttr(editor, writer, block, 'fontColor', DONE_COLOR);
            setBlockAttr(editor, writer, block, 'strikethrough', newKind === 'CANCELLED' ? true : null);
        } else if (CLOSED.includes(oldKind)) {
            setBlockAttr(editor, writer, block, 'fontColor', null);
            setBlockAttr(editor, writer, block, 'strikethrough', null);
        }
    });
    editor.editing.view.focus();

    if (noteId && !CLOSED.includes(oldKind)) {
        await syncPlanner(plannerId(noteId, oldKind, text),
            CLOSED.includes(newKind) ? null : plannerId(noteId, newKind, text));
    }
}

// op: { type: 'set', iso } | { type: 'remove' }; hit is a dateHit or null (add)
async function changeDateEditor(area, block, kind, dHit, op) {
    const editor = await getEditor(area);
    if (!editor) { api.showError && api.showError("Task date: couldn't reach the editor"); return; }
    const noteId = activeNoteId();
    const oldText = blockTaskText(block, kind);
    const newText = applyDateToText(oldText, dHit ? dHit.token : null, op);

    if (dHit) {
        let s = dHit.start, e = dHit.end;
        if (op.type === 'remove') {
            const t = dHit.node.textContent;
            if (s > 0 && /\s/.test(t[s - 1])) s -= 1;
            else if (/\s/.test(t[e] || '')) e += 1;
        }
        const ms = modelPos(editor, dHit.node, s);
        const me = modelPos(editor, dHit.node, e);
        if (!ms || !me) return;
        editor.model.change(writer => {
            const node = ms.textNode || ms.nodeAfter;
            const attrs = node && node.getAttributes ? Object.fromEntries(node.getAttributes()) : {};
            writer.remove(writer.createRange(ms, me));
            if (op.type === 'set') writer.insertText(`@${op.iso}`, attrs, ms);
        });
    } else if (op.type === 'set') {
        const tn = firstTextNode(block);
        const p = tn && modelPos(editor, tn, 0);
        if (!p) return;
        editor.model.change(writer => {
            writer.insertText(` @${op.iso}`, writer.createPositionAt(p.parent, 'end'));
        });
    }
    editor.editing.view.focus();

    if (noteId) {
        await syncPlanner(plannerId(noteId, kind, oldText), plannerId(noteId, kind, newText),
            op.type === 'set' ? op.iso : null);
    }
}

// Same edit applied to the planner-visible text, for computing the new id.
function applyDateToText(text, token, op) {
    if (token) {
        const re = new RegExp(`(^|\\s)@${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`);
        return collapse(op.type === 'set' ? text.replace(re, `$1@${op.iso}`) : text.replace(re, '$1'));
    }
    return op.type === 'set' ? collapse(`${text} @${op.iso}`) : text;
}

/* ── Read-only mode: rewrite the saved HTML ────────────────────────── */

const norm = s => (s || '').replace(/\s+/g, '');
const isClosedColor = s => /#cfcfcf|rgb\(\s*207,\s*207,\s*207\s*\)/i.test(s || '');

// Task blocks in document order, ignoring content of included notes.
// Rendered side trusts data-task-kind (set by highlight); source side runs the
// same prefix detection highlight() uses, so both lists line up 1:1.
function taskBlocks(root, rendered) {
    return [...root.querySelectorAll('p, li')].filter(b => {
        if (b.closest('.include-note')) return false;
        if (rendered) return b.hasAttribute('data-task-kind');
        const t = b.textContent.trimStart();
        return PREFIXES.some(k => t === k || t.startsWith(k + ' '));
    });
}

function unwrapEl(el) {
    const p = el.parentNode;
    while (el.firstChild) p.insertBefore(el.firstChild, el);
    el.remove();
}

// Remove DONE/CANCELLED styling (grey span, <s>) from a source block.
function stripClosed(block) {
    block.querySelectorAll('s').forEach(el => { if (!inNestedList(el, block)) unwrapEl(el); });
    block.querySelectorAll('span').forEach(el => {
        if (inNestedList(el, block) || !isClosedColor(el.style.color)) return;
        el.style.removeProperty('color');
        if (!el.getAttribute('style')) el.removeAttribute('style');
        if (!el.attributes.length) unwrapEl(el);
    });
}

// Leading inline nodes of a block (everything before the first nested block).
function leadingInline(block) {
    const out = [];
    for (const n of block.childNodes) {
        if (n.nodeType === 1 && BLOCK_TAGS.test(n.tagName)) break;
        out.push(n);
    }
    return out;
}

function appendToLine(doc, block, text) {
    const inl = leadingInline(block);
    const after = inl[inl.length - 1];
    const tn = doc.createTextNode(text);
    if (after) block.insertBefore(tn, after.nextSibling);
    else block.insertBefore(tn, block.firstChild);
}

function stripStamp(doc, block) {
    const nodes = ownTextNodes(block, doc);
    const last = nodes[nodes.length - 1];
    if (last && STAMP_RE.test(last.textContent)) last.textContent = last.textContent.replace(STAMP_RE, '');
}

// Wrap the block's leading inline content in the planner's closed styling.
function applyClosed(doc, block, kind) {
    const span = doc.createElement('span');
    span.setAttribute('style', `color:${DONE_COLOR}`);
    const inner = kind === 'CANCELLED' ? span.appendChild(doc.createElement('s')) : span;
    const nodes = leadingInline(block);
    block.insertBefore(span, block.firstChild);
    nodes.forEach(n => inner.appendChild(n));
}

// Locate the clicked block in the saved HTML, let mutate() change it, save.
async function rewriteSource(area, block, mutate) {
    const noteId = activeNoteId();
    if (!noteId) throw new Error('no active note');
    const idx = taskBlocks(area, true).indexOf(block);
    if (idx < 0) throw new Error('task line not found on screen');
    const wantText = norm(block.textContent);

    const html = await api.runOnBackend(id => api.getNote(id).getContent(), [noteId]);
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
    const src = taskBlocks(doc.body, false)[idx];
    if (!src || norm(src.textContent) !== wantText) {
        throw new Error('note changed or a different note is active — reload and try again');
    }
    mutate(doc, src);
    const out = doc.body.innerHTML;
    await api.runOnBackend((id, content) => { api.getNote(id).setContent(content); }, [noteId, out]);
    return noteId;
}

async function changeKindReadOnly(area, block, oldKind, newKind) {
    try {
        const text = blockTaskText(block, oldKind);
        const noteId = await rewriteSource(area, block, (doc, src) => {
            stripClosed(src);
            const tn = firstTextNode(src, doc);
            const lead = tn ? tn.textContent.length - tn.textContent.trimStart().length : 0;
            if (!tn || !tn.textContent.startsWith(oldKind, lead)) throw new Error('prefix not found in source');
            tn.textContent = tn.textContent.slice(0, lead) + newKind + tn.textContent.slice(lead + oldKind.length);
            if (CLOSED.includes(oldKind)) stripStamp(doc, src);
            if (CLOSED.includes(newKind)) {
                appendToLine(doc, src, ` ${newKind === 'DONE' ? '✓' : '✕'} ${todayIso()}`);
                applyClosed(doc, src, newKind);
            }
        });
        if (!CLOSED.includes(oldKind)) {
            await syncPlanner(plannerId(noteId, oldKind, text),
                CLOSED.includes(newKind) ? null : plannerId(noteId, newKind, text));
        }
    } catch (err) {
        console.error('task kind (read-only):', err);
        api.showError && api.showError(`Task kind change failed: ${err.message || err}`);
    }
}

async function changeDateReadOnly(area, block, kind, dHit, op) {
    try {
        const oldText = blockTaskText(block, kind);
        const newText = applyDateToText(oldText, dHit ? dHit.token : null, op);
        const noteId = await rewriteSource(area, block, (doc, src) => {
            if (dHit) {
                const re = new RegExp(`(^|\\s)@${dHit.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`);
                const node = ownTextNodes(src, doc).find(n => re.test(n.textContent));
                if (!node) throw new Error('date not found in source');
                node.textContent = op.type === 'set'
                    ? node.textContent.replace(re, `$1@${op.iso}`)
                    : node.textContent.replace(re, '$1').replace(/\s{2,}/g, ' ');
            } else if (op.type === 'set') {
                appendToLine(doc, src, ` @${op.iso}`);
            }
        });
        await syncPlanner(plannerId(noteId, kind, oldText), plannerId(noteId, kind, newText),
            op.type === 'set' ? op.iso : null);
    } catch (err) {
        console.error('task date (read-only):', err);
        api.showError && api.showError(`Task date change failed: ${err.message || err}`);
    }
}

/* ── Menus ─────────────────────────────────────────────────────────── */

let menuEl = null;
function closeMenu() {
    if (menuEl) { menuEl.remove(); menuEl = null; }
}

// items: [{ label, kind?, cls?, onPick }] | { separator: true } | { element }
function openMenu(rect, items) {
    closeMenu();
    const m = document.createElement('div');
    m.className = 'task-kind-menu';
    for (const it of items) {
        if (it.separator) { m.appendChild(Object.assign(document.createElement('div'), { className: 'task-kind-sep' })); continue; }
        if (it.element) { m.appendChild(it.element); continue; }
        const item = document.createElement('div');
        item.className = `task-kind-item${it.cls ? ' ' + it.cls : ''}`;
        if (it.kind) item.dataset.kind = it.kind.toLowerCase();
        item.textContent = it.label;
        item.addEventListener('mousedown', ev => {
            ev.preventDefault();      // keep editor focus/selection
            ev.stopPropagation();
            closeMenu();
            it.onPick();
        });
        m.appendChild(item);
    }
    m.style.left = `${rect.left}px`;
    m.style.top = `${rect.bottom + 4}px`;
    document.body.appendChild(m);
    // keep inside the viewport
    const r = m.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 8) m.style.top = `${Math.max(8, rect.top - r.height - 4)}px`;
    if (r.right > window.innerWidth - 8) m.style.left = `${Math.max(8, window.innerWidth - r.width - 8)}px`;
    menuEl = m;
}

function dateMenuItems(currentIso, apply) {
    const t = todayIso();
    const items = [
        { label: `Today · ${prettyIso(t)}`, onPick: () => apply({ type: 'set', iso: t }) },
        { label: `Tomorrow · ${prettyIso(addDays(t, 1))}`, onPick: () => apply({ type: 'set', iso: addDays(t, 1) }) },
    ];
    for (let i = 2; i <= 7; i++) {
        const iso = addDays(t, i);
        const dow = todayDate(); dow.setDate(dow.getDate() + i);
        if (dow.getDay() === 0 || dow.getDay() === 6) continue;   // weekdays only
        items.push({ label: prettyIso(iso), onPick: () => apply({ type: 'set', iso }) });
    }
    const base = currentIso && currentIso > t ? currentIso : t;
    items.push({ label: `+1 week · ${prettyIso(addDays(base, 7))}`, onPick: () => apply({ type: 'set', iso: addDays(base, 7) }) });

    const row = document.createElement('div');
    row.className = 'task-kind-date-row';
    const input = document.createElement('input');
    input.type = 'date';
    input.value = currentIso || t;
    input.addEventListener('change', () => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return;
        const iso = input.value;
        closeMenu();
        apply({ type: 'set', iso });
    });
    row.appendChild(input);
    items.push({ separator: true }, { element: row });
    if (currentIso) {
        items.push({ separator: true }, { label: 'Remove date', cls: 'task-kind-remove', onPick: () => apply({ type: 'remove' }) });
    }
    return items;
}

function kindMenuItems(current, onKind, onSchedule) {
    const items = MENU_ORDER.filter(k => k !== current).map(k => ({ label: k, kind: k, onPick: () => onKind(k) }));
    if (!CLOSED.includes(current)) {
        items.push({ separator: true }, { label: '📅 Schedule…', cls: 'task-kind-schedule', onPick: onSchedule });
    }
    return items;
}

// First resolvable @date hit on the block's own line, if any.
function blockDateHit(area, block) {
    return (dateHits.get(area) || []).find(h => h.block === block) || null;
}

document.addEventListener('mousedown', e => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });
document.addEventListener('scroll', e => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
}, true);

function attachMenus(area) {
    area.addEventListener('click', e => {
        const editing = area.getAttribute('contenteditable') === 'true';

        // 1) @date token → reschedule menu
        const dHit = dateHitAt(area, e);
        if (dHit && (!dHit.block.closest('.include-note') || editing)) {
            e.preventDefault();
            e.stopPropagation();
            const kind = dHit.block.getAttribute('data-task-kind').toUpperCase();
            const apply = op => editing
                ? changeDateEditor(area, dHit.block, kind, dHit, op)
                : changeDateReadOnly(area, dHit.block, kind, dHit, op);
            const rect = dHit.range.getBoundingClientRect();
            openMenu(rect, dateMenuItems(resolveToken(dHit.token), apply));
            return;
        }

        // 2) prefix → kind menu
        let block, kind, rect, onKind;
        if (!editing) {
            const chip = e.target && e.target.closest && e.target.closest('code.task-prefix');
            if (!chip || chip.closest('.ck-content') !== area || chip.closest('.include-note')) return;
            block = chip.parentElement;
            kind = chip.textContent;
            rect = chip.getBoundingClientRect();
            onKind = k => changeKindReadOnly(area, block, kind, k);
        } else {
            const hit = prefixHit(area, e);
            if (!hit) return;
            block = hit.block;
            kind = hit.kind;
            rect = hit.rect;
            onKind = k => changeKindEditor(area, hit, k);
        }
        e.preventDefault();
        e.stopPropagation();
        const onSchedule = () => {
            const existing = blockDateHit(area, block);
            const apply = op => editing
                ? changeDateEditor(area, block, kind, existing, op)
                : changeDateReadOnly(area, block, kind, existing, op);
            openMenu(rect, dateMenuItems(existing ? resolveToken(existing.token) : null, apply));
        };
        openMenu(rect, kindMenuItems(kind, onKind, onSchedule));
    });
    area.addEventListener('mousemove', e => {
        const over = !!dateHitAt(area, e) || !!prefixHit(area, e);
        document.body.classList.toggle('task-prefix-hover', over);
    });
    area.addEventListener('mouseleave', () => document.body.classList.remove('task-prefix-hover'));
}

/* ── Toolbar count on the Weekly Planner launcher ──────────────────── */

let countTimer = null;
let lastCount = null;

function scheduleCountRefresh(delay = 0) {
    clearTimeout(countTimer);
    countTimer = setTimeout(refreshCount, delay);
}

async function refreshCount() {
    try {
        const rows = await api.runOnBackend((kinds, attrLabels) => {
            const stateNote = api.getNoteWithLabel('plannerdata');
            const cfgNote = api.getNoteWithLabel('plannerConfig');
            let data = {};
            try { data = JSON.parse((stateNote && stateNote.getContent()) || '{}'); } catch (e) { data = {}; }
            let cfg = { mode: 'exclude', subtrees: [] };
            try {
                const raw = cfgNote && cfgNote.getContent();
                if (raw) {
                    const p = JSON.parse(raw);
                    cfg = { mode: p.mode === 'include' ? 'include' : 'exclude', subtrees: Array.isArray(p.subtrees) ? p.subtrees : [] };
                }
            } catch (e) { /* defaults */ }
            let includeArchived = true;
            const sa = stateNote && stateNote.getLabelValue('wp_scan_archived');
            if (sa != null && /^(false|no|0|off)$/i.test(String(sa).trim())) includeArchived = false;

            const sqlList = arr => arr.map(v => "'" + String(v).replace(/'/g, "''") + "'").join(',');
            const roots = (cfg.subtrees || []).map(s => s.noteId).filter(Boolean);
            if (cfg.mode === 'include' && !roots.length) return [];
            const scope = new Set(roots);
            let frontier = roots.slice();
            for (let depth = 0; depth < 50 && frontier.length; depth++) {
                const kids = api.sql.getRows(`SELECT DISTINCT noteId FROM branches WHERE parentNoteId IN (${sqlList(frontier)}) AND isDeleted = 0`);
                frontier = [];
                for (const r of kids) if (!scope.has(r.noteId)) { scope.add(r.noteId); frontier.push(r.noteId); }
            }
            const sys = new Set([stateNote && stateNote.noteId, cfgNote && cfgNote.noteId].filter(Boolean));
            const inScope = id => !sys.has(id) && (!scope.size || (cfg.mode === 'include' ? scope.has(id) : !scope.has(id)));

            const cleanText = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
                .replace(/\s+/g, ' ').trim();
            const slug = t => t.replace(/(^|\s)~\d+[dw](?=\s|$)/g, ' ').trim().replace(/\s+/g, '_').slice(0, 48);
            const tokenOf = t => { const m = t.match(/(^|\s)@(\S+)(?=\s|$)/); return m ? m[2].toLowerCase() : null; };
            const findRe = new RegExp(`(^|>|<br\\s*/?>)\\s*(${kinds.join('|')})\\s+([\\s\\S]*?)(?=</(?:p|li|div|h[1-6])>|<br\\s*/?>|$)`, 'g');

            const out = [];
            const rows = api.sql.getRows("SELECT noteId FROM notes WHERE isDeleted = 0 AND isProtected = 0 AND type = 'text'");
            for (const row of rows) {
                if (!inScope(row.noteId)) continue;
                const note = api.getNote(row.noteId);
                if (!note) continue;
                if (!includeArchived && note.hasLabel('archived')) continue;
                const content = note.getContent();
                if (!content || typeof content !== 'string') continue;
                findRe.lastIndex = 0;
                let m;
                while ((m = findRe.exec(content)) !== null) {
                    const text = cleanText(m[3]);
                    if (!text) continue;
                    const id = `${row.noteId}::${m[2]}::${slug(text)}`;
                    out.push([data[id] || null, tokenOf(text)]);
                }
            }
            const seen = new Set();
            for (const label of attrLabels) {
                for (const note of api.getNotesWithLabel(label)) {
                    if (seen.has(note.noteId)) continue;
                    const v = note.getLabelValue(label);
                    if (v === 'done' || v === 'cancelled') continue;
                    if (!includeArchived && note.hasLabel('archived')) continue;
                    if (!inScope(note.noteId)) continue;
                    seen.add(note.noteId);
                    const title = note.title || '(no title)';
                    const id = `${note.noteId}::ATTR::${label}::${title.trim().replace(/\s+/g, '_').slice(0, 48)}`;
                    out.push([data[id] || null, tokenOf(title)]);
                }
            }
            return out;
        }, [PLANNER_KINDS, ['todo', 'email']]);

        const t = todayIso();
        let today = 0, overdue = 0;
        for (const [sched, token] of rows) {
            const eff = sched || resolveToken(token);
            if (!eff) continue;
            if (eff === t) today++;
            else if (eff < t) overdue++;
        }
        lastCount = { today, overdue };
        renderBadge();
    } catch (err) {
        console.error('task toolbar count:', err);
    }
}

function findLauncherButton() {
    const icons = document.querySelectorAll(`.${LAUNCHER_ICON}`);
    for (const icon of icons) {
        if (icon.closest('.ck-content, .tree, .note-detail, .task-kind-menu')) continue;
        const btn = icon.closest('button, .launcher-button, [role="button"]') || icon;
        if (btn.closest('#launcher-pane, #launcher-container, .launcher-pane, [class*="launcher"]') || btn.classList.contains('launcher-button')) {
            return btn;
        }
    }
    return null;
}

function renderBadge() {
    if (!lastCount) return;
    const btn = findLauncherButton();
    if (!btn) return;
    let badge = btn.querySelector(':scope > .task-count-badge');
    if (!badge) {
        badge = document.createElement('span');
        badge.className = 'task-count-badge';
        btn.appendChild(badge);
        btn.classList.add('task-count-host');
    }
    const r = btn.getBoundingClientRect();
    const pane = btn.closest('#launcher-pane, #launcher-container, .launcher-pane') || btn.parentElement;
    const pr = pane ? pane.getBoundingClientRect() : r;
    const horizontal = pr.width > pr.height;
    btn.classList.toggle('task-count-horizontal', horizontal);
    btn.classList.toggle('task-count-vertical', !horizontal);

    const { today, overdue } = lastCount;
    const html = horizontal
        ? `<span class="tc-today${today ? '' : ' tc-zero'}">${today} today</span>` +
          (overdue ? `<span class="tc-overdue">${overdue} overdue</span>` : '')
        : `<span class="tc-today${today ? '' : ' tc-zero'}">${today}</span>` +
          (overdue ? `<span class="tc-overdue">${overdue}</span>` : '');
    if (badge.innerHTML !== html) badge.innerHTML = html;
    btn.setAttribute('title', `Weekly Planner — ${today} today, ${overdue} overdue`);
}

/* ── Wiring ────────────────────────────────────────────────────────── */

function processArea(area) {
    highlight(area);
    colourDates(area);
}

function checkAreas() {
    document.querySelectorAll('.ck-content').forEach(area => {
        if (area._taskHighlightObserved) return;
        area._taskHighlightObserved = true;
        processArea(area);
        attachMenus(area);

        let pending = false;
        new MutationObserver(() => {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => { pending = false; processArea(area); });
        }).observe(area, { childList: true, subtree: true, characterData: true });
    });
    if (lastCount && !document.querySelector('.task-count-badge')) renderBadge();
}

new MutationObserver(checkAreas).observe(document.body, { childList: true, subtree: true });
setTimeout(checkAreas, 200);

// Count: on startup, every 2 min, when the window regains focus, and ~2 s
// after any note/attribute change (Trilium's entitiesReloaded event — covers
// edits here, in the planner, in other windows and via sync). The hook is the
// same shared registry the planner uses, so triggerEvent is wrapped only once.
(function subscribeToNoteChanges() {
    const ac = window.glob && window.glob.appContext;
    if (!ac || typeof ac.triggerEvent !== 'function') return;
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
    ac.__taskPlannerListeners.add((lr) => {
        let changed = false;
        try { changed = (lr.getNoteIds ? lr.getNoteIds() : []).length > 0; } catch (_) {}
        try { changed = changed || (Array.isArray(lr.contentNoteIdToComponentId) && lr.contentNoteIdToComponentId.length > 0); } catch (_) {}
        try { changed = changed || (lr.getAttributeRows ? lr.getAttributeRows() : []).length > 0; } catch (_) {}
        if (changed) scheduleCountRefresh(2000);
    });
})();

scheduleCountRefresh(1500);
setInterval(() => scheduleCountRefresh(0), 120000);
let lastFocusRefresh = 0;
window.addEventListener('focus', () => {
    if (Date.now() - lastFocusRefresh < 20000) return;
    lastFocusRefresh = Date.now();
    scheduleCountRefresh(0);
});
// Re-colour dates when the day rolls over (relative buckets change).
setInterval(() => { for (const area of dateHits.keys()) colourDates(area); }, 600000);
