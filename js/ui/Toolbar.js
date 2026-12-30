/**
 * Toolbar — tool selection from the left toolbar (a bottom bar on phones).
 *
 * Nine buttons. Two of them are groups: the button carries the last used tool of the group in
 * `data-tool`, a click selects it, and a second click, a press-and-hold, a click on the corner mark or
 * ArrowRight opens the flyout with the others.
 */
import { Flyout } from './Flyout.js';
import { shortcutKey } from './ShortcutKey.js';

const READ_ONLY_TOOLS = ['pan', 'select'];
const READ_ONLY_NOTE = '雲端白板為唯讀，僅能使用「選取」與「平移」';
const TOOL_LOCK_KEY = 'wb_tool_lock';
const GROUP_KEY = 'wb_tool_groups';
const HOLD_MS = 350;
const CORNER_PX = 14;

/** Tools that sit in a group: icon, name and tooltip of the group button while the tool is on it. */
const GROUPS = Object.freeze({
    shapes: {
        rectangle: { icon: 'rectangle', label: '矩形', tooltip: '矩形 (R)，再按一次換圖形' },
        circle: { icon: 'circle', label: '圓形', tooltip: '圓形 (C)，再按一次換圖形' },
        line: { icon: 'pen_size_2', label: '線段', tooltip: '線段 (L)，再按一次換圖形' },
        arrow: { icon: 'north_east', label: '箭頭', tooltip: '箭頭 (A)，再按一次換圖形' }
    },
    data: {
        matrix: { icon: 'grid_on', label: '矩陣', tooltip: '矩陣 (1)，再按一次換結構' },
        stack: { icon: 'table_rows', label: '堆疊', tooltip: '堆疊 (2)，再按一次換結構' },
        queue: { icon: 'view_week', label: '佇列', tooltip: '佇列 (3)，再按一次換結構' }
    }
});

const SHORTCUTS = Object.freeze({
    v: 'select', h: 'pan', r: 'rectangle', c: 'circle', l: 'line', a: 'arrow', t: 'text', m: 'markdown', p: 'pen', e: 'eraser',
    // Number keys for the contest data structures. Graph and tree share one editor.
    1: 'matrix', 2: 'stack', 3: 'queue', 4: 'graph', 5: 'graph'
});

/** Tool for a key press without Ctrl/Alt, or undefined. Shift+digit belongs to "fit view". */
export function toolForKey(key, shift = false) {
    if (shift && /\d/.test(key)) return undefined;
    return SHORTCUTS[key.toLowerCase()];
}

/** Keys that begin a new value in a selected matrix cell instead of choosing a tool or opening help. */
export const startsCellText = key => /^[\d.+\-*#@&=%<>^~()[\]{}|_$:;]$/.test(key);

/** Letters that choose a tool or lock it (Q). */
export const isShortcutLetter = key => /^[a-z]$/i.test(key) && (key.toLowerCase() === 'q' || Boolean(toolForKey(key)));

export class Toolbar {
    constructor(app) {
        this.app = app;
        this.currentTool = 'select';
        this._lastReadOnlyHint = 0;
        this._groups = new Map();   // name -> { button, flyout }
        // Tool lock (Q): when off (default) shape/line/text tools return to Select after one creation.
        try { this.toolLocked = localStorage.getItem(TOOL_LOCK_KEY) === '1'; } catch { this.toolLocked = false; }
        this._init();
    }

    _isReadOnly() {
        return Boolean(this.app.cloudBoards?.isReadOnly) ||
            document.body.classList.contains('wb-cloud-readonly');
    }

    _init() {
        const toolbar = document.getElementById('toolbar');
        if (!toolbar) return;

        toolbar.querySelectorAll('.toolbar-btn[data-group]').forEach(button => this._initGroup(toolbar, button));
        this._restoreGroups();

        toolbar.addEventListener('click', event => {
            const button = event.target.closest('.toolbar-btn');
            if (button && !button.dataset.group) this.setTool(button.dataset.tool);
        });
        // Arrow keys walk the bar, as expected from role="toolbar".
        toolbar.addEventListener('keydown', event => {
            const buttons = [...toolbar.querySelectorAll('.toolbar-btn')];
            const index = buttons.indexOf(event.target.closest('.toolbar-btn'));
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (index < 0 || !step) return;
            event.preventDefault();
            buttons[(index + step + buttons.length) % buttons.length].focus();
        });

        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => {
            if (e.defaultPrevented || e.isComposing || e.target.isContentEditable ||
                e.target.closest?.('input, textarea, select, [role="dialog"], .modal-overlay, #settings-modal.open') ||
                this.app._pendingElementDialogElement) return;
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const key = shortcutKey(e);
            if (this.app._typesIntoCell?.(e) || this.app._gestureActive?.()) return;
            if (key === 'q' && !e.repeat) { this.setToolLocked(!this.toolLocked); return; }
            const tool = toolForKey(key, e.shiftKey);
            if (tool) this.setTool(tool);
        });

        // CloudBoards toggles `wb-cloud-readonly` on <body>; mirror it onto the drawing tools so the
        // buttons say why they do nothing (aria-disabled + tooltip) instead of silently ignoring clicks.
        this._syncReadOnly();
        if (typeof MutationObserver !== 'undefined') {
            new MutationObserver(() => this._syncReadOnly())
                .observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
    }

    // ── Groups ────────────────────────────────────────────────────

    _initGroup(toolbar, button) {
        const menu = document.getElementById(button.getAttribute('aria-controls'));
        const flyout = new Flyout(button, menu, {
            side: () => toolbar.offsetWidth > toolbar.offsetHeight ? 'above' : 'right'
        });
        this._groups.set(button.dataset.group, { button, menu, flyout });
        menu.addEventListener('click', event => {
            const item = event.target.closest('[data-tool]');
            if (item) this.setTool(item.dataset.tool);
        });

        const openFlyout = () => { if (this._isReadOnly()) this.setTool(button.dataset.tool); else flyout.open(); };
        let hold = 0, held = false;
        const release = () => { clearTimeout(hold); hold = 0; };
        button.addEventListener('pointerdown', event => {
            held = false;
            if (event.button) return;
            release();
            hold = setTimeout(() => { held = true; openFlyout(); }, HOLD_MS);
        });
        for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, release);
        button.addEventListener('contextmenu', event => { event.preventDefault(); release(); openFlyout(); });
        button.addEventListener('keydown', event => {
            if (event.key !== 'ArrowRight') return;
            event.preventDefault();
            openFlyout();
        });
        button.addEventListener('click', event => {
            if (held) { held = false; return; }
            const box = button.getBoundingClientRect();
            const onCorner = event.detail > 0 &&
                event.clientX > box.right - CORNER_PX && event.clientY > box.bottom - CORNER_PX;
            if (flyout.isOpen) flyout.close();
            else if (onCorner || this.currentTool === button.dataset.tool) openFlyout();
            else this.setTool(button.dataset.tool);
        });
    }

    _restoreGroups() {
        let saved = {};
        try { saved = JSON.parse(localStorage.getItem(GROUP_KEY)) || {}; } catch { /* first run, private mode */ }
        for (const [name, tools] of Object.entries(GROUPS)) {
            if (Object.hasOwn(tools, saved[name])) this._showInGroup(name, saved[name]);
        }
    }

    /** Put `tool` on the button of its group, so the bar always shows what a click will do. */
    _showInGroup(name, tool) {
        const button = this._groups.get(name)?.button;
        if (!button || button.dataset.tool === tool) return;
        const { icon, label, tooltip } = GROUPS[name][tool];
        button.dataset.tool = tool;
        button.dataset.baseTooltip = button.dataset.tooltip = tooltip;
        button.dataset.baseLabel = label;
        button.setAttribute('aria-label', label);
        button.querySelector('.material-symbols-outlined').textContent = icon;
        this._syncReadOnly();
        try {
            localStorage.setItem(GROUP_KEY, JSON.stringify(Object.fromEntries(
                [...this._groups].map(([key, group]) => [key, group.button.dataset.tool]))));
        } catch { /* private mode */ }
    }

    // ── Read-only boards ──────────────────────────────────────────

    _syncReadOnly() {
        const readOnly = this._isReadOnly();
        document.querySelectorAll('#toolbar .toolbar-btn[data-tool]').forEach(btn => {
            if (READ_ONLY_TOOLS.includes(btn.dataset.tool)) return;
            if (btn.dataset.baseTooltip === undefined) btn.dataset.baseTooltip = btn.dataset.tooltip || '';
            const tooltip = readOnly
                ? `${btn.dataset.baseTooltip}（${READ_ONLY_NOTE}）`
                : btn.dataset.baseTooltip;
            if (btn.dataset.tooltip !== undefined) btn.dataset.tooltip = tooltip;
            // Keep the short accessible name (no shortcut text); only add the note when read-only.
            if (btn.dataset.baseLabel === undefined) btn.dataset.baseLabel = btn.getAttribute('aria-label') || '';
            const label = btn.dataset.baseLabel;
            if (label) btn.setAttribute('aria-label', readOnly ? `${label}（${READ_ONLY_NOTE}）` : label);
            if (readOnly) btn.setAttribute('aria-disabled', 'true');
            else btn.removeAttribute('aria-disabled');
        });
    }

    // ── Tool state ────────────────────────────────────────────────

    /** Keep the current drawing tool after creating something (Q), instead of returning to Select. */
    setToolLocked(locked) {
        this.toolLocked = Boolean(locked);
        try { localStorage.setItem(TOOL_LOCK_KEY, this.toolLocked ? '1' : '0'); } catch { /* private mode */ }
        this.app._toast?.(this.toolLocked
            ? '已鎖定工具：繪製後保持目前工具'
            : '已解除工具鎖定：繪製後回到選取');
    }

    /** Called after a shape/line/text is created: back to Select unless the tool is locked. */
    finishCreation() {
        if (!this.toolLocked && this.currentTool !== 'select') this.setTool('select');
    }

    setTool(tool) {
        if (this._isReadOnly() && !READ_ONLY_TOOLS.includes(tool)) {
            const now = Date.now();
            if (now - this._lastReadOnlyHint > 2500) {
                this._lastReadOnlyHint = now;
                this.app._toast?.(`${READ_ONLY_NOTE}。`);
            }
            return;
        }
        const changed = this.currentTool !== tool;
        this.currentTool = tool;
        for (const [name, tools] of Object.entries(GROUPS)) if (tools[tool]) this._showInGroup(name, tool);

        // Update button states (the graph button also covers the older `tree` tool id).
        const shown = tool === 'tree' ? 'graph' : tool;
        document.querySelectorAll('.toolbar-btn[data-tool]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tool === shown);
            btn.setAttribute('aria-pressed', String(btn.dataset.tool === shown));
        });
        for (const { menu } of this._groups.values()) {
            menu.querySelectorAll('[data-tool]').forEach(item =>
                item.setAttribute('aria-checked', String(item.dataset.tool === tool)));
        }

        // A drawing tool works on the next object, so an old selection would only make the colour ambiguous.
        const app = this.app;
        if (changed && !READ_ONLY_TOOLS.includes(tool) && app.selectionManager?.selectedElements.length) {
            app.selectionManager.clear();
            app._clearAllCellSelections?.();
            app.layerPanel?.update();
        }

        // Update cursor
        const canvas = document.getElementById('main-canvas');
        canvas.className = '';
        if (tool === 'pan') canvas.classList.add('panning');
        else if (tool !== 'select') canvas.classList.add('crosshair');

        app.propertyPanel?.update();
        app._updateEmptyHint?.();
        app.renderer.markDirty();
    }
}
