/**
 * LayerPanel — the list of objects from front to back, bottom right. Collapsed to its header until opened.
 *
 * update() is called after almost every edit. While collapsed it only refreshes the count and the running
 * numbers. While open it renders just the rows inside the scroll window (keyed by element id, so focus and
 * scroll position survive), which keeps boards with thousands of strokes fast.
 */
import { elementsInFrontOrder } from '../core/ElementOrder.js';
import { isImeKey } from '../core/InputMethod.js';
import { LayerNumbers, buildLayerRows, customLayerName, layerName, layerType, strokeGroupName } from '../core/LayerNames.js';
import { i18n } from './I18n.js';
import { isSaveKey } from './ShortcutKey.js';

const OPEN_KEY = 'wb_layers_open';
const OVERSCAN = 6;
const DRAG_START_PX = 4;
const AUTOSCROLL_EDGE_PX = 28;

function symbol(className, name = '') {
    const span = document.createElement('span');
    span.className = `material-symbols-outlined ${className}`;
    span.setAttribute('aria-hidden', 'true');
    span.textContent = name;
    return span;
}

export class LayerPanel {
    constructor(app) {
        this.app = app;
        this._panel = document.getElementById('layer-panel');
        this._list = document.getElementById('layer-list');
        this._toggle = document.getElementById('toggle-layers');
        this._count = document.getElementById('layer-count');
        this._numbers = new LayerNumbers();
        this._rows = [];                // row models, front to back
        this._nodes = new Map();        // row key -> { node, parts, state } of the rendered rows
        this._openStrokes = new WeakSet();  // strokes whose group row is expanded
        this._focusKey = null;          // roving tabindex
        this._anchorKey = null;         // start of a Shift range
        this._shownSelection = '';      // last selection scrolled into view
        this._drag = null;
        this._renaming = null;
        if (!this._list) return;

        this._body = document.createElement('div');
        this._body.className = 'layer-rows';
        this._body.setAttribute('role', 'presentation');
        this._dropLine = document.createElement('div');
        this._dropLine.className = 'layer-drop-line';
        this._dropLine.hidden = true;
        this._list.append(this._body);

        // Phones start closed: there the list covers part of the board.
        let open = false;
        if (!window.matchMedia?.('(max-width: 640px)').matches) try { open = localStorage.getItem(OPEN_KEY) === '1'; } catch { /* private mode */ }
        this.setOpen(open, { remember: false });
        this._panel.querySelector('.layer-panel-header').addEventListener('click', () => this.setOpen(!this.isOpen));
        this._list.addEventListener('scroll', () => this._renderWindow(), { passive: true });
        this._list.addEventListener('keydown', event => this._onKey(event));
        this._list.addEventListener('focusin', event => {
            const key = event.target.closest('.layer-item')?.dataset.key;
            if (key && key !== this._focusKey) { this._focusKey = key; this._syncTabStops(); }
        });
        window.addEventListener('resize', () => this._renderWindow());
        this._bindDrag();
    }

    get _readOnly() { return Boolean(this.app.cloudBoards?.isReadOnly); }

    get isOpen() { return !this._panel.classList.contains('collapsed'); }

    setOpen(open, { remember = true } = {}) {
        this._panel.classList.toggle('collapsed', !open);
        this._toggle.setAttribute('aria-expanded', String(open));
        this._toggle.setAttribute('aria-label', open ? '收合圖層' : '展開圖層');
        this._toggle.querySelector('.material-symbols-outlined').textContent = open ? 'expand_more' : 'expand_less';
        if (remember) try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* private mode */ }
        this._shownSelection = '';
        this.update();
    }

    /** Name shown for `el` here and in the property panel. */
    nameOf(el) { return layerName(el, this._numbers.of(el), i18n.locale); }

    // ── Rendering ─────────────────────────────────────────────────

    update() {
        if (!this._list) return;
        const elements = this.app.elements;
        this._numbers.sync(elements);
        const empty = elements.length === 0;
        if (this._panel.hidden !== empty) this._panel.hidden = empty;
        const count = String(elements.length);
        if (this._count.textContent !== count) this._count.textContent = count;
        if (empty || !this.isOpen) {
            this._rows = [];
            this._clearNodes();
            return;
        }
        this._rows = buildLayerRows(elementsInFrontOrder(elements),
            strokes => this._openStrokes.has(strokes[0]) || this._openStrokes.has(strokes.at(-1)));
        this._rowHeight = parseFloat(getComputedStyle(this._list).getPropertyValue('--layer-row')) || 32;
        this._body.style.height = `${this._rows.length * this._rowHeight}px`;
        this._list.setAttribute('aria-rowcount', String(this._rows.length));
        if (!this._rows.some(row => row.key === this._focusKey)) this._focusKey = this._rows[0].key;
        this._revealSelection();
        this._renderWindow();
    }

    /** Scroll to what was just selected on the canvas; do nothing while the selection stays the same. */
    _revealSelection() {
        const selected = this.app.selectionManager.selectedElements;
        const signature = `${selected.length}:${selected[0]?.id}:${selected.at(-1)?.id}`;
        if (signature === this._shownSelection) return;
        this._shownSelection = signature;
        if (!selected.length || this._list.contains(document.activeElement)) return;
        const index = this._rows.findIndex(row => row.els.includes(selected[0]));
        if (index >= 0) this._scrollToRow(index);
    }

    _scrollToRow(index) {
        const top = index * this._rowHeight;
        const list = this._list;
        if (top < list.scrollTop) list.scrollTop = top;
        else if (top + this._rowHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + this._rowHeight - list.clientHeight;
    }

    _clearNodes() {
        for (const { node } of this._nodes.values()) node.remove();
        this._nodes.clear();
    }

    _renderWindow() {
        if (!this._rows.length) return;
        const height = this._rowHeight;
        const first = Math.max(0, Math.floor(this._list.scrollTop / height) - OVERSCAN);
        const last = Math.min(this._rows.length, Math.ceil((this._list.scrollTop + this._list.clientHeight) / height) + OVERSCAN);
        const selected = new Set(this.app.selectionManager.selectedElements);
        const wanted = new Set();
        const focusedKey = this._body.contains(document.activeElement)
            ? document.activeElement.closest('.layer-item')?.dataset.key : null;
        for (let index = 0; index < this._rows.length; index++) {
            const row = this._rows[index];
            // A focused row stays rendered outside the window, or keyboard focus would be lost.
            if ((index < first || index >= last) && row.key !== focusedKey) continue;
            wanted.add(row.key);
            let entry = this._nodes.get(row.key);
            if (!entry) {
                entry = this._createRow(row.key);
                this._nodes.set(row.key, entry);
                this._body.append(entry.node);
            }
            this._syncRow(entry, row, index, selected);
        }
        for (const [key, { node }] of this._nodes) {
            if (wanted.has(key)) continue;
            node.remove();
            this._nodes.delete(key);
        }
        this._syncTabStops();
    }

    _createRow(key) {
        const node = document.createElement('div');
        node.className = 'layer-item';
        node.setAttribute('role', 'row');
        node.dataset.key = key;
        const grip = symbol('layer-grip', 'drag_indicator');
        const twisty = symbol('layer-twisty');
        const icon = symbol('layer-icon');
        const main = document.createElement('span');
        main.className = 'layer-main';
        main.setAttribute('role', 'gridcell');
        const name = document.createElement('span');
        name.className = 'layer-name';
        main.append(grip, twisty, icon, name);
        const actions = document.createElement('span');
        actions.className = 'layer-actions';
        actions.setAttribute('role', 'gridcell');
        const button = (className, onClick) => {
            const element = document.createElement('button');
            element.type = 'button';
            element.className = className;
            element.append(symbol(''));
            element.addEventListener('click', event => { event.stopPropagation(); onClick(); });
            actions.append(element);
            return element;
        };
        const lock = button('layer-lock', () => this._toggleLock(this._row(key)));
        const vis = button('layer-visibility', () => this._toggleVisibility(this._row(key)));
        node.append(main, actions);

        node.addEventListener('click', event => {
            if (this._renaming || this._suppressClick) return;
            const row = this._row(key);
            if (!row) return;
            node.focus({ preventScroll: true });
            if (row.group && event.target.closest('.layer-twisty')) this._setExpanded(row, !row.expanded);
            else this._select(row, event);
        });
        node.addEventListener('dblclick', event => {
            if (event.target.closest('button, input, .layer-twisty')) return;
            const row = this._row(key);
            if (row?.group) this._setExpanded(row, !row.expanded);
            else if (row) this._startRename(row);
        });
        return { node, parts: { icon, twisty, name, vis, lock }, state: {} };
    }

    _syncRow({ node, parts, state }, row, index, selected) {
        const el = row.els[0];
        const set = (key, value, apply) => { if (state[key] !== value) { state[key] = value; apply(value); } };
        set('index', index, value => {
            node.style.transform = `translateY(${value * this._rowHeight}px)`;
            node.setAttribute('aria-rowindex', String(value + 1));
        });
        const chosen = row.els.reduce((sum, item) => sum + selected.has(item), 0);
        set('selected', chosen === 0 ? 'none' : chosen === row.els.length ? 'all' : 'some', value => {
            node.classList.toggle('selected', value === 'all');
            node.classList.toggle('partly-selected', value === 'some');
            node.setAttribute('aria-selected', String(value === 'all'));
        });
        set('level', row.level, value => node.setAttribute('aria-level', String(value)));
        set('group', `${row.group}:${row.expanded}`, () => {
            node.classList.toggle('layer-group', row.group);
            parts.twisty.textContent = row.group ? (row.expanded ? 'expand_more' : 'chevron_right') : '';
            if (row.group) node.setAttribute('aria-expanded', String(row.expanded));
            else {
                node.removeAttribute('aria-expanded');
                node.dataset.elId = el.id;
            }
        });
        set('icon', layerType(el).icon, value => { parts.icon.textContent = value; });
        set('color', el.type === 'image' || el.type === 'mermaid' ? '' : el.color, value => { parts.icon.style.color = value; });
        const name = row.group ? strokeGroupName(row.els.length, i18n.locale) : this.nameOf(el);
        const hidden = row.els.every(item => item.hidden);
        const locked = row.els.every(item => item.locked);
        set('name', name, value => {
            if (this._renaming?.key !== row.key) parts.name.textContent = value;
            parts.name.title = value;
            parts.vis.setAttribute('aria-label', `圖層可見 ${value}`);
            parts.lock.setAttribute('aria-label', `圖層鎖定 ${value}`);
        });
        set('hidden', hidden, value => {
            node.classList.toggle('is-hidden', value);
            parts.vis.classList.toggle('on', value);
            parts.vis.firstChild.textContent = value ? 'visibility_off' : 'visibility';
            parts.vis.title = value ? '顯示圖層' : '隱藏圖層';
            parts.vis.setAttribute('aria-pressed', String(!value));
        });
        set('locked', locked, value => {
            parts.lock.classList.toggle('on', value);
            parts.lock.firstChild.textContent = value ? 'lock' : 'lock_open';
            parts.lock.title = value ? '解鎖圖層' : '鎖定圖層';
            parts.lock.setAttribute('aria-pressed', String(value));
        });
    }

    /** One tab stop for the list; the buttons of the focused row are reachable with Tab. */
    _syncTabStops() {
        for (const [key, { node, parts }] of this._nodes) {
            const tabIndex = key === this._focusKey ? 0 : -1;
            node.tabIndex = tabIndex;
            parts.vis.tabIndex = parts.lock.tabIndex = tabIndex;
        }
    }

    _row(key) { return this._rows.find(row => row.key === key); }

    _setExpanded(row, expanded) {
        for (const el of row.els) if (expanded) this._openStrokes.add(el); else this._openStrokes.delete(el);
        this.update();
    }

    // ── Selection ─────────────────────────────────────────────────

    /** Click: select and reveal. Ctrl/⌘ adds or removes, Shift selects the range from the last click. */
    _select(row, { ctrlKey = false, metaKey = false, shiftKey = false } = {}) {
        const app = this.app;
        const tool = app.toolbar?.currentTool;
        if (tool && tool !== 'select' && tool !== 'pan') app.toolbar.setTool('select');
        const manager = app.selectionManager;
        let targets = row.els;
        const from = shiftKey ? this._rows.findIndex(item => item.key === this._anchorKey) : -1;
        if (from >= 0) {
            const to = this._rows.indexOf(row);
            targets = this._rows.slice(Math.min(from, to), Math.max(from, to) + 1).flatMap(item => item.els);
        } else this._anchorKey = row.key;
        targets = [...new Set(targets)].filter(el => !el.locked);

        if (ctrlKey || metaKey) {
            const current = new Set(manager.selectedElements);
            const add = !targets.every(el => current.has(el));
            for (const el of targets) if (add) current.add(el); else current.delete(el);
            targets = [...current];
        }
        manager.selectedElements = targets;
        manager._rememberSelectedColor();
        if (!ctrlKey && !metaKey && !shiftKey) app._fitView(row.els, { reveal: true, animate: false });
        app.propertyPanel.update();
        app.renderer.markDirty();
        this.update();
    }

    // ── Visibility, lock, name ────────────────────────────────────

    _setFlag(els, prop, value, description) {
        const changed = els.filter(el => Boolean(el[prop]) !== value);
        const apply = next => {
            for (const el of changed) el[prop] = next;
            this.app.renderer.markDirty();
        };
        apply(value);
        this.app.history.push({ description, undo: () => apply(!value), redo: () => apply(value) });
        this.app.propertyPanel.update();
        this.update();
    }

    _toggleVisibility(row) {
        if (!row || this._readOnly) return;
        this._setFlag(row.els, 'hidden', !row.els.every(el => el.hidden), 'Layer visibility');
    }

    _toggleLock(row) {
        if (!row || this._readOnly) return;
        const locked = !row.els.every(el => el.locked);
        if (locked) {
            for (const el of row.els) this._cancelEditsForLock(el);
            const locking = new Set(row.els);
            const manager = this.app.selectionManager;
            manager.selectedElements = manager.selectedElements.filter(el => !locking.has(el));
        }
        this._setFlag(row.els, 'locked', locked, 'Layer lock');
    }

    /** Give `el` a name of its own; an empty name goes back to the automatic one. */
    rename(el, value) {
        const name = value.trim().slice(0, 1024);
        if (name === this.nameOf(el) || (!name && !customLayerName(el))) return;
        const before = { label: el.label, labelIsCustom: el.labelIsCustom };
        const after = { label: name || el.shapeType || el.type, labelIsCustom: Boolean(name) };
        const apply = label => { Object.assign(el, label); this.app._refreshUI(); };
        apply(after);
        this.app.history.push({ description: 'Rename', undo: () => apply(before), redo: () => apply(after) });
    }

    _startRename(row) {
        const entry = this._nodes.get(row.key);
        if (!entry || row.group || this._readOnly) return;
        const el = row.els[0];
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'layer-rename';
        input.maxLength = 1024;
        input.setAttribute('aria-label', i18n.t('物件名稱'));    // the observer skips .layer-name
        input.value = this.nameOf(el);
        this._renaming = { key: row.key };
        entry.parts.name.replaceChildren(input);
        input.focus();
        input.select();
        const finish = commit => {
            if (!this._renaming) return;
            this._renaming = null;
            const value = input.value;
            entry.state.name = null;
            entry.parts.name.replaceChildren();
            if (commit) this.rename(el, value);
            this.update();
        };
        input.addEventListener('blur', () => finish(true));     // the focus belongs to whatever was clicked
        input.addEventListener('keydown', event => {
            if (isSaveKey(event)) return;
            event.stopPropagation();
            if (isImeKey(event)) return;
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();
            finish(event.key === 'Enter');
            this._nodes.get(row.key)?.node.focus({ preventScroll: true });
        });
    }

    // ── Keyboard ──────────────────────────────────────────────────

    _focusRow(index) {
        const row = this._rows[Math.max(0, Math.min(this._rows.length - 1, index))];
        if (!row) return;
        this._focusKey = row.key;
        this._scrollToRow(this._rows.indexOf(row));
        this._renderWindow();
        this._nodes.get(row.key)?.node.focus({ preventScroll: true });
    }

    _onKey(event) {
        // Keys on the small buttons (Enter, Space) belong to the buttons; only arrows move on.
        const onRow = event.target.classList.contains('layer-item');
        const index = this._rows.findIndex(row => row.key === event.target.closest('.layer-item')?.dataset.key);
        const row = this._rows[index];
        if (!row || (event.ctrlKey || event.metaKey) && event.key !== ' ') return;
        const { key } = event;
        if (event.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
            this._moveRow(row.els, key === 'ArrowUp' ? index - 1 : this._nextSibling(index, 2));
            this._focusRow(this._rows.findIndex(item => item.key === row.key));
        } else if (key === 'ArrowDown') this._focusRow(index + 1);
        else if (key === 'ArrowUp') this._focusRow(index - 1);
        else if (key === 'Home') this._focusRow(0);
        else if (key === 'End') this._focusRow(this._rows.length - 1);
        else if (key === 'ArrowRight' && row.group && !row.expanded) this._setExpanded(row, true);
        else if (key === 'ArrowLeft' && row.group && row.expanded) this._setExpanded(row, false);
        else if (onRow && (key === 'Enter' || key === ' ')) this._select(row, event);
        else if (onRow && key === 'F2') this._startRename(row);
        else return;    // Delete, undo and the tool shortcuts go on to the app
        event.preventDefault();
        event.stopPropagation();
    }

    /** Gap `steps` rows further down, skipping the strokes inside an expanded group. */
    _nextSibling(index, steps) {
        let gap = index;
        for (let step = 0; step < steps; step++) {
            const level = this._rows[index].level;
            do gap++; while (gap < this._rows.length && this._rows[gap].level > level);
        }
        return Math.min(gap, this._rows.length);
    }

    // ── Drag to reorder ───────────────────────────────────────────

    /** Drop `els` into the gap above row `gap`, that is in front of the first object below it that stays. */
    _moveRow(els, gap) {
        if (this._readOnly || gap < 0) return;
        const moving = new Set(els);
        let below = null;
        for (let index = gap; index < this._rows.length && !below; index++) {
            below = this._rows[index].els.find(el => !moving.has(el)) || null;
        }
        if (this.app.layerManager.placeInFrontOf(els, below)) this.app._autosave?.();
        this.update();
    }

    /** Mouse and pen drag the whole row, touch drags the grip (a swipe on the row scrolls the list). */
    _bindDrag() {
        const list = this._list;
        list.addEventListener('pointerdown', event => {
            this._suppressClick = false;
            this._drag = null;
            const node = event.target.closest('.layer-item');
            if (!node || event.button || this._readOnly || event.target.closest('button, input')) return;
            if (event.pointerType === 'touch' && !event.target.closest('.layer-grip')) return;
            const row = this._row(node.dataset.key);
            const selected = this.app.selectionManager.selectedElements;
            const els = row.els.every(el => selected.includes(el)) ? selected.slice() : row.els;
            this._drag = { id: event.pointerId, x: event.clientX, y: event.clientY, els, gap: null };
        });
        list.addEventListener('pointermove', event => {
            const drag = this._drag;
            if (!drag || drag.id !== event.pointerId) return;
            if (drag.gap === null) {
                // Let go outside the list, which the list does not hear about before it has the pointer.
                if (!event.buttons) { this._drag = null; return; }
                if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_START_PX) return;
                list.setPointerCapture(event.pointerId);
                list.classList.add('dragging');
                this._body.append(this._dropLine);
                this._dropLine.hidden = false;
            }
            const box = list.getBoundingClientRect();
            if (event.clientY < box.top + AUTOSCROLL_EDGE_PX) list.scrollTop -= 12;
            else if (event.clientY > box.bottom - AUTOSCROLL_EDGE_PX) list.scrollTop += 12;
            const y = event.clientY - box.top + list.scrollTop;
            drag.gap = Math.max(0, Math.min(this._rows.length, Math.round(y / this._rowHeight)));
            this._dropLine.style.transform = `translateY(${drag.gap * this._rowHeight}px)`;
        });
        const end = commit => event => {
            const drag = this._drag;
            if (!drag || drag.id !== event.pointerId) return;
            this._drag = null;
            list.classList.remove('dragging');
            this._dropLine.hidden = true;
            if (drag.gap === null) return;
            this._suppressClick = true;     // the click that follows a drag is not a selection
            if (commit) this._moveRow(drag.els, drag.gap);
        };
        list.addEventListener('pointerup', end(true));
        list.addEventListener('pointercancel', end(false));
    }

    _cancelEditsForLock(element) {
        const transform = this.app.transform;
        const transformTouchesElement = transform?.targetElement === element ||
            transform?.startPositions?.some(position => position.el === element);
        if (transform?.mode && transformTouchesElement) {
            this.app._cancelPointerInteraction?.(this.app._activePointerId ?? null);
        }

        if (this.app._textEditing === element) {
            this.app._finishTextEditing?.(true, true);
        }
        this.app._cancelInlineEditForElement?.(element);
    }
}
