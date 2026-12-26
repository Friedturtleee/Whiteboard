/**
 * Markdown notes: creating, editing in the docked side panel, and ticking task-list boxes on the canvas.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 *
 * The note on the board is the preview: it is laid out again shortly after each keystroke. One editing
 * session is one undo step. Local autosave stores the text as it is typed; a cloud board receives the
 * edit when the session ends (MarkdownElement.serialize, `_sharedDraft`).
 */
import { MarkdownElement, CODE_LANGUAGES, normalizeCodeLanguage } from '../elements/MarkdownElement.js';
import { loadMarkdownLibraries } from '../elements/MarkdownLibraries.js';
import { HitTest } from '../canvas/HitTest.js';
import { isImeKey } from '../core/InputMethod.js';
import { openSidePanel, getOpenSidePanel } from '../ui/SidePanel.js';
import { isModalOpen } from '../ui/Modal.js';
import { shortcutKey } from '../ui/ShortcutKey.js';
import { i18n } from '../ui/I18n.js';
import {
    applyEdit, continueLine, cycleHeading, fenceAt, htmlToMarkdown, indentLines, insertBlock, insertCode, insertLink,
    insertMathBlock, insertTable, toggleList, toggleTask, toggleWrap
} from '../core/MarkdownEditing.js';

const LANGUAGE_KEY = 'wb_markdown_language';
const MIN_UPDATE_DELAY_MS = 30;
const MAX_UPDATE_DELAY_MS = 500;
const MAX_PASTED_HTML_LENGTH = 2_000_000;

/** What the editor keeps of a text: the text field turns CRLF into LF, and blank lines around the note go away. */
const cleanText = text => text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();

const inlineMath = (text, start, end) => toggleWrap(text, start, end, '$');
/** [icon, label, command]; null = the code block button and its language list. */
const TOOLS = [
    ['title', '標題（重複按切換大小）', cycleHeading],
    ['format_bold', '粗體 (Ctrl+B)', (text, start, end) => toggleWrap(text, start, end, '**')],
    ['format_italic', '斜體 (Ctrl+I)', (text, start, end) => toggleWrap(text, start, end, '*')],
    ['format_list_bulleted', '項目清單', (text, start, end) => toggleList(text, start, end, 'bullet')],
    ['format_list_numbered', '編號清單', (text, start, end) => toggleList(text, start, end, 'ordered')],
    ['checklist', '待辦清單', (text, start, end) => toggleList(text, start, end, 'task')],
    ['format_quote', '引用', (text, start, end) => toggleList(text, start, end, 'quote')],
    ['table', '表格', (text, start, end) => insertTable(text, start, end, i18n.locale === 'zh-TW' ? ['欄位', '說明'] : ['Column', 'Notes'])],
    ['link', '連結 (Ctrl+K)', insertLink],
    ['function', '行內數學式 (Ctrl+M)', inlineMath],
    ['functions', '獨立數學式', insertMathBlock],
    ['code', '行內程式碼 (Ctrl+E)', (text, start, end) => toggleWrap(text, start, end, '`')],
    null
];
const SHORTCUTS = { b: TOOLS[1][2], i: TOOLS[2][2], k: insertLink, m: inlineMath, e: TOOLS[11][2] };

const CPP_TEMPLATE = `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    return 0;
}`;
/** Note content, not interface text, so both languages live here. `select` is highlighted after inserting. */
const TEMPLATES = [
    ['題目筆記', {
        'zh-TW': { select: '題目名稱', text: `## 題目名稱

- 來源：
- 限制：$1 \\le n \\le 2 \\times 10^5$

### 想法

- [ ] 觀察
- [ ] 證明
- [ ] 實作

### 複雜度

時間 $O(n \\log n)$，空間 $O(n)$` },
        en: { select: 'Problem name', text: `## Problem name

- Source:
- Limits: $1 \\le n \\le 2 \\times 10^5$

### Idea

- [ ] Observation
- [ ] Proof
- [ ] Code

### Complexity

Time $O(n \\log n)$, memory $O(n)$` }
    }],
    ['複雜度表', {
        'zh-TW': { select: '', text: `| $n$ 上限 | 複雜度 | 常見作法 |
| --- | --- | --- |
| $20$ | $O(2^n)$ | 枚舉子集、狀壓 DP |
| $500$ | $O(n^3)$ | 區間 DP、Floyd |
| $5000$ | $O(n^2)$ | 二維 DP |
| $10^6$ | $O(n \\log n)$ | 排序、線段樹 |
| $10^{18}$ | $O(\\log n)$ | 快速冪、數學 |` },
        en: { select: '', text: `| Max $n$ | Complexity | Typical approach |
| --- | --- | --- |
| $20$ | $O(2^n)$ | Subsets, bitmask DP |
| $500$ | $O(n^3)$ | Interval DP, Floyd |
| $5000$ | $O(n^2)$ | 2D DP |
| $10^6$ | $O(n \\log n)$ | Sorting, segment tree |
| $10^{18}$ | $O(\\log n)$ | Fast power, math |` }
    }],
    ['程式碼', { 'zh-TW': { code: true }, en: { code: true } }]
];

function iconButton(icon, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    const symbol = document.createElement('span');
    symbol.className = 'material-symbols-outlined';
    symbol.textContent = icon;
    symbol.setAttribute('aria-hidden', 'true');
    button.append(symbol);
    return button;
}

export class MarkdownEditorModule {
    _createMarkdown(wx, wy) {
        const el = new MarkdownElement(wx, wy, '');
        this._applyInheritedColor(el);
        // Narrow windows and high zoom levels: start with a column that fits on the screen.
        const room = (this.canvas.clientWidth - 90) / this.camera.zoom;
        el.width = el.renderWidth = Math.min(el.width, Math.max(160, room));
        this._showMarkdownDialog(el, true);
    }

    /**
     * Open the editor for `el`. isNew: the note is put on the board now but only becomes an undo step when
     * the editor is confirmed; cancelled or left empty, nothing remains.
     */
    _showMarkdownDialog(el, isNew = false) {
        if (this._markdownSession?.element === el) {
            this._markdownSession.textarea.focus({ preventScroll: true });
            return;
        }
        getOpenSidePanel()?.confirm();
        if (!isNew && !this.elements.includes(el)) return;
        loadMarkdownLibraries();

        const isCloud = Boolean(this.cloudBoards?.isCloudBoard);
        const { undoStack } = this.history;
        const historyLength = undoStack.length;
        const lastCommand = undoStack[historyLength - 1];
        let originalText = el.markdownText || '';
        if (isNew) {
            this.elements.push(el);
            this.layerManager._reindex();
            if (isCloud) el._live = true;                  // not sent before it is finished
        } else if (isCloud) {
            el._sharedDraft = { markdownText: originalText, height: el.height };
        }
        let originalState = JSON.parse(JSON.stringify(el.serialize()));
        const originalIndex = this.elements.indexOf(el);

        const textarea = document.createElement('textarea');
        let updateTimer = 0;
        const isPresent = () => this.elements.includes(el);
        const showStatus = () => {
            const error = MarkdownElement.sizeError(textarea.value);
            panel.setStatus(error, error ? 'error' : '');
        };
        const update = () => {
            clearTimeout(updateTimer);
            updateTimer = 0;
            templates.hidden = textarea.value.length > 0;
            showStatus();
            if (el.markdownText === textarea.value || !isPresent()) return;
            el.markdownText = textarea.value;
            el._render();
            // While writing at the end, keep the last line in view.
            if (textarea.selectionEnd >= textarea.value.trimEnd().length) this._revealMarkdown(el, { followEnd: true });
            if (!isCloud) this._autosave();
        };
        const flush = () => { if (updateTimer) update(); };

        /** Replace text through the browser's own editing command, so Ctrl+Z in the text field keeps working. */
        const apply = edit => {
            if (!edit) return false;
            let { from, to, insert } = edit;
            const { value } = textarea;
            if (value.length - (to - from) + insert.length > MarkdownElement.MAX_SOURCE_LENGTH) {
                panel.setStatus('Markdown 資料不得超過 1 MB。', 'error');
                return false;
            }
            while (from < to && insert && value[from] === insert[0]) { from++; insert = insert.slice(1); }
            while (from < to && insert && value[to - 1] === insert.at(-1)) { to--; insert = insert.slice(0, -1); }
            textarea.focus({ preventScroll: true });
            if (from !== to || insert) {
                textarea.setSelectionRange(from, to);
                const done = insert ? document.execCommand('insertText', false, insert) : document.execCommand('delete');
                if (!done) {
                    textarea.setRangeText(insert, from, to, 'end');
                    textarea.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }
            textarea.setSelectionRange(edit.start, edit.end);
            return true;
        };
        const run = command => apply(command(textarea.value, textarea.selectionStart, textarea.selectionEnd));

        /** Ends the session without touching the note; also used when a collaborator changes or deletes it. */
        const finish = () => {
            clearTimeout(updateTimer);
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('click', onClick, true);
            document.removeEventListener('pointerup', onPointerUp, true);
            document.removeEventListener('keydown', onKeyDown, true);
            delete el._live;
            el._sharedDraft = null;
            this._markdownSession = null;
            this._markdownDialogCancel = this._markdownDialogConfirm = this._markdownDialogClose = null;
            this._clearPendingElementDialog(el);
        };
        const historyUntouched = () => undoStack.length === historyLength && undoStack[historyLength - 1] === lastCommand;
        /** A new note was moved or resized while being written: that is part of creating it. What was added to the
            board meanwhile (an image dropped on it, a paste that took a moment) keeps its own undo step. */
        const dropSessionHistory = () => {
            if (undoStack.length <= historyLength || undoStack[historyLength - 1] !== lastCommand) return;
            undoStack.push(...undoStack.splice(historyLength).filter(command => command.added && !command.added.includes(el)));
        };

        const confirm = () => {
            flush();
            const text = cleanText(textarea.value);
            const present = isPresent();
            finish();
            if (!present) {
                // Deleted meanwhile, e.g. from the context menu.
            } else if (!text && isNew) {
                dropSessionHistory();
                this._deleteElement(el);
            } else if (!text) {
                this._setMarkdownText(el, originalText);
                this.history.pushDelete(this, [el]);
                this._deleteElement(el);
            } else {
                const kept = !isNew && text === cleanText(originalText) ? originalText : text;
                if (kept !== el.markdownText) this._setMarkdownText(el, kept);
                if (isNew) {
                    dropSessionHistory();
                    this._pushCreation(el);
                } else if (kept !== originalText) {
                    this._pushMarkdownEdit(el, { text: originalText, height: originalState.height }, { text, height: el.height });
                }
                this.selectionManager.select(el);
            }
            this._refreshUI();
        };
        const cancel = () => {
            const present = isPresent();
            const unmoved = historyUntouched();
            finish();
            if (present && isNew) {
                dropSessionHistory();
                this._deleteElement(el);
            } else if (present && unmoved) {
                this._restoreElementSnapshot(el, originalState, originalIndex);
            } else if (present) {
                this._setMarkdownText(el, originalText);     // keep a move or resize: it has its own undo step
            }
            this._refreshUI();
        };

        const panel = openSidePanel({
            title: 'Markdown', icon: 'markdown', className: 'markdown-panel', width: 460,
            storageKey: 'wb_panel_width_markdown', onConfirm: confirm, onCancel: cancel
        });

        // ── Content ─────────────────────────────────
        const tools = document.createElement('div');
        tools.className = 'markdown-tools';
        tools.setAttribute('role', 'toolbar');
        tools.setAttribute('aria-label', '格式');
        // Pressing a button must not take the focus, or the selection, away from the text.
        tools.addEventListener('mousedown', event => { if (event.target.closest('button')) event.preventDefault(); });
        const language = document.createElement('select');
        language.setAttribute('aria-label', '程式碼語言');
        language.title = '程式碼語言';
        for (const [id, name] of CODE_LANGUAGES) {
            const option = new Option(name, id);
            option.dataset.noI18n = '';
            language.add(option);
        }
        let savedLanguage = 'cpp';
        try { savedLanguage = localStorage.getItem(LANGUAGE_KEY) || 'cpp'; } catch { /* private mode */ }
        const showLanguage = id => { language.value = CODE_LANGUAGES.some(([known]) => known === id) ? id : savedLanguage; };
        showLanguage(savedLanguage);
        for (const tool of TOOLS) {
            const button = tool ? iconButton(tool[0], tool[1]) : iconButton('code_blocks', '程式碼區塊');
            button.addEventListener('click', () => run(tool ? tool[2]
                : (text, start, end) => insertCode(text, start, end, language.value)));
            tools.append(button);
        }
        tools.append(language);
        language.addEventListener('change', () => {
            savedLanguage = language.value;
            try { localStorage.setItem(LANGUAGE_KEY, savedLanguage); } catch { /* private mode */ }
            // Inside a code block the list changes that block.
            const { selectionStart: start, selectionEnd: end } = textarea;
            const fence = fenceAt(textarea.value, start);
            if (!fence) { textarea.focus(); return; }
            const shift = language.value.length - (fence.languageEnd - fence.languageStart);
            apply({ from: fence.languageStart, to: fence.languageEnd, insert: language.value, start: start + shift, end: end + shift });
        });

        const templates = document.createElement('div');
        templates.className = 'markdown-templates';
        const templateLabel = document.createElement('span');
        templateLabel.textContent = '範本';
        templates.append(templateLabel);
        for (const [name, versions] of TEMPLATES) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'side-panel-button';
            button.textContent = name;
            button.addEventListener('click', () => {
                const template = versions[i18n.locale] || versions.en;
                if (template.code) {
                    const code = language.value === 'cpp' ? CPP_TEMPLATE : '';
                    const edit = insertCode(code, 0, code.length, language.value);
                    const caret = edit.start + (code ? code.indexOf('\n\n    return') + 1 : 0);
                    apply({ ...edit, from: 0, to: textarea.value.length, start: caret, end: caret });
                } else {
                    const at = Math.max(0, template.text.indexOf(template.select));
                    const range = template.select ? [at, template.select.length] : undefined;
                    apply(insertBlock(textarea.value, 0, textarea.value.length, template.text, range));
                }
            });
            templates.append(button);
        }

        textarea.className = 'markdown-source';
        textarea.setAttribute('aria-label', 'Markdown 原始碼');
        textarea.placeholder = '輸入 Markdown，白板會同步顯示';
        textarea.spellcheck = false;
        textarea.maxLength = MarkdownElement.MAX_SOURCE_LENGTH;
        textarea.value = originalText;
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        textarea.addEventListener('input', () => {
            templates.hidden = textarea.value.length > 0;
            clearTimeout(updateTimer);
            updateTimer = setTimeout(update,
                Math.min(MAX_UPDATE_DELAY_MS, Math.max(MIN_UPDATE_DELAY_MS, el._layoutCost * 2)));
        });
        textarea.addEventListener('keydown', event => {
            if (isImeKey(event) || event.altKey) return;
            const modifier = event.ctrlKey || event.metaKey;
            if (event.key === 'Tab' && !modifier) {
                event.preventDefault();
                run((text, start, end) => indentLines(text, start, end, event.shiftKey));
            } else if (event.key === 'Enter' && !modifier && !event.shiftKey) {
                if (run(continueLine)) event.preventDefault();
            } else if (modifier && !event.shiftKey && SHORTCUTS[shortcutKey(event)]) {
                event.preventDefault();
                run(SHORTCUTS[shortcutKey(event)]);
            }
        });
        textarea.addEventListener('paste', event => {
            const html = event.clipboardData?.getData('text/html');
            if (!html || html.length > MAX_PASTED_HTML_LENGTH) return;
            const { value, selectionStart, selectionEnd } = textarea;
            if (fenceAt(value, selectionStart)) return;
            const text = htmlToMarkdown(new DOMParser().parseFromString(html, 'text/html').body);
            if (!text) return;
            const caret = selectionStart + text.length;
            if (apply({ from: selectionStart, to: selectionEnd, insert: text, start: caret, end: caret })) event.preventDefault();
        });
        const trackCaret = () => showLanguage(normalizeCodeLanguage(fenceAt(textarea.value, textarea.selectionStart)?.language || savedLanguage));
        textarea.addEventListener('keyup', trackCaret);
        textarea.addEventListener('click', trackCaret);
        templates.hidden = Boolean(originalText);
        panel.body.append(tools, templates, textarea);
        textarea.scrollTop = textarea.scrollHeight;
        showStatus();

        // ── The board stays usable ──────────────────
        let tap = null;
        const onPointerDown = event => {
            if (event.target !== this.canvas) return;
            if (event.button === 1 || this._spaceHeld || this.toolbar.currentTool === 'pan') return;
            const { x, y } = this._worldPos(event);
            const hit = HitTest.hitTestAll(this.elements, x, y, this.camera);
            if (hit === el || (this.selectionManager.isSelected(el) && HitTest.hitTestHandles(el, x, y, this.camera))) return;
            if (!hit && event.button === 2) return;                       // right-drag pans
            if (event.pointerType === 'touch') {                          // may become a pinch: decide on release
                tap = tap ? null : { id: event.pointerId, x: event.clientX, y: event.clientY };
                return;
            }
            panel.confirm();
        };
        /**
         * Zooming keeps the editor open; any other control applies the text first. Not before the click: the top bar
         * moves back when the panel closes, away from under a pressed button. A press that began in the panel and
         * ended elsewhere (selecting text) is a click on the body.
         */
        const onClick = event => {
            if (event.target === document.body || event.target === this.canvas || panel.root.contains(event.target)) return;
            if (!event.target.closest?.('#zoom-bar, #toast-region')) panel.confirm();
        };
        const onPointerUp = event => {
            if (!tap || event.pointerId !== tap.id) return;
            const moved = Math.hypot(event.clientX - tap.x, event.clientY - tap.y);
            tap = null;
            if (moved < 10) panel.confirm();
        };
        const onKeyDown = event => {
            if (event.key !== 'Escape' || isImeKey(event) || panel.root.contains(event.target) || isModalOpen()) return;
            event.preventDefault();
            event.stopPropagation();
            panel.cancel();
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('pointerup', onPointerUp, true);
        document.addEventListener('keydown', onKeyDown, true);

        this._pendingElementDialogElement = el;
        /** A collaborator moved or recoloured this note: take that over and keep writing. */
        const mergeRemote = incoming => {
            if (isNew || incoming.markdownText !== originalText) return false;
            originalState = JSON.parse(JSON.stringify(incoming.serialize()));
            const draft = el.markdownText;
            el.deserialize(originalState);
            if (isCloud) el._sharedDraft = { markdownText: originalText, height: el.height };
            if (draft !== originalText) {
                el.markdownText = draft;
                el._render();
            }
            return true;
        };
        /** A collaborator changed the text or deleted the note: never throw away what was written here. */
        const closeForRemote = () => {
            const text = cleanText(textarea.value);
            const draft = { ...el.serialize(), markdownText: text };
            const changed = Boolean(text) && text !== cleanText(originalText);
            finish();
            panel.close();
            if (changed) this._keepDraftCopy(draft);
        };
        this._markdownSession = { element: el, textarea, apply, flush, mergeRemote };
        this._markdownDialogConfirm = () => panel.confirm();
        this._markdownDialogCancel = () => panel.cancel();
        this._markdownDialogClose = closeForRemote;

        this.toolbar.finishCreation();
        this.selectionManager.select(el);
        this._updatePanels();
        this._revealMarkdown(el);
        // After the click that opened the editor, which would otherwise move the focus to the canvas.
        requestAnimationFrame(() => { if (panel.isOpen) textarea.focus({ preventScroll: true }); });
    }

    _setMarkdownText(el, text, height = null) {
        el.markdownText = text;
        if (height === null) el._render();
        else el.restoreHeight(height);
        this._updateConnectedLines([el.id]);
    }

    _pushMarkdownEdit(el, before, after) {
        this.history.push({
            description: 'Edit Markdown',
            undo: () => this._setMarkdownText(el, before.text, before.height),
            redo: () => this._setMarkdownText(el, after.text, after.height)
        });
    }

    /** Tick or untick the task-list box at a world point. Returns true when there was one. */
    _toggleMarkdownTask(el, wx, wy) {
        if (el.type !== 'markdown' || el.locked || this.cloudBoards?.isReadOnly) return false;
        const session = this._markdownSession?.element === el ? this._markdownSession : null;
        session?.flush();
        const index = el.hitTestTask(wx, wy);
        if (index < 0) return false;
        const text = session ? session.textarea.value : el.markdownText;
        const edit = toggleTask(text, index, el.taskCount);
        if (!edit) return false;
        if (session) {
            const { selectionStart: start, selectionEnd: end } = session.textarea;
            session.apply({ ...edit, start, end });
            session.flush();
        } else {
            const before = { text, height: el.height };
            this._setMarkdownText(el, applyEdit(text, edit));
            this._pushMarkdownEdit(el, before, { text: el.markdownText, height: el.height });
        }
        return true;
    }

    /** Pan (never zoom) so the note, or its last line while writing, is not under the panel. */
    _revealMarkdown(el, { followEnd = false } = {}) {
        const area = this._getCanvasWorkArea();
        const { camera } = this;
        const bounds = el.getRotatedBounds();
        const a = camera.worldToScreen(bounds.x, bounds.y);
        const b = camera.worldToScreen(bounds.x + bounds.w, bounds.y + bounds.h);
        const right = area.x + area.width, bottom = area.y + area.height;
        let dx = 0, dy = 0;
        if (followEnd) {
            if (b.y > bottom) dy = bottom - b.y;
        } else {
            if (b.x > right) dx = right - b.x;
            if (a.x + dx < area.x) dx = area.x - a.x;
            if (b.y > bottom) dy = bottom - b.y;
            if (a.y + dy < area.y) dy = area.y - a.y;
        }
        if (!dx && !dy) return;
        this._animateCamera({ zoom: camera.zoom, x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom },
            { animate: !followEnd });
    }
}
