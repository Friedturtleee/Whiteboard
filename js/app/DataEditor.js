/**
 * Editing an element's data in the docked side panel, with the board as the live preview.
 *
 * `_openElementEditor()` owns the life cycle shared by every data editor (matrix, stack, queue here,
 * graph and tree in StructureEditor.js): preview while typing, one undo step on confirm, exact
 * restoration on cancel. Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { MatrixElement } from '../elements/MatrixElement.js';
import { StackElement } from '../elements/StackElement.js';
import { QueueElement } from '../elements/QueueElement.js';
import { splitDataTokens, formatDataToken } from '../core/DataTokens.js';
import { customLayerName } from '../core/LayerNames.js';
import { getOpenSidePanel, openSidePanel } from '../ui/SidePanel.js';
import { createDataTextArea } from '../ui/DataTextArea.js';
import { i18n } from '../ui/I18n.js';
import { MAX_DATA_STRUCTURE_INPUT_LENGTH, isEmptyDataStructureInput } from './constants.js';

const PREVIEW_DELAY_MS = 120;
const snapshotOf = element => JSON.parse(JSON.stringify(element.serialize()));

/** DOM helper: h('button', { type: 'button', onclick }, 'text', child…) */
export function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key in node && !key.startsWith('aria-')) node[key] = value;
        else if (value !== false && value != null) node.setAttribute(key, value);
    }
    node.append(...children.filter(child => child != null));
    return node;
}

/** One row of mutually exclusive buttons. `set(value)` updates it without calling onChange. */
export function segments(label, choices, onChange, { wide = false } = {}) {
    const root = h('div', { className: `editor-segments${wide ? ' is-wide' : ''}`, role: 'group', 'aria-label': label });
    const buttons = choices.map(([value, text, title]) => {
        const button = h('button', { type: 'button', title: title || '', onclick: () => { control.set(value); onChange(value); } }, text);
        button.dataset.value = value;
        return button;
    });
    root.append(...buttons);
    const control = {
        root,
        set(value) { for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.value === value)); }
    };
    return control;
}

export const joinStatus = parts => parts.filter(Boolean).map(part => i18n.t(part)).join(' · ');

export class DataEditorModule {
    /**
     * @param element  the element to edit; for a new one it is already on the board, not in the history
     * @param options  title, icon, isNew
     *   mount(edit)   builds the panel content; `edit.schedule()` / `edit.preview()` refresh the board
     *   update(edit)  applies the input to `edit.element` and returns { error, line, status, empty };
     *                 on an error the element must keep its last valid state. More elements than the edited one
     *                 go into `edit.extras`: shown at once, put on the board when the editor is confirmed
     *   draft()       a string that identifies the input: unchanged = nothing to save
     *   reload(edit)  optional: `edit.element` was changed on the canvas, take that over into the input
     */
    _openElementEditor(element, { title, icon, isNew = false, mount, update, draft, reload = () => {} }) {
        // One editor at a time: keep what the open one holds, unless it is invalid.
        if (getOpenSidePanel()?.confirm() === false) getOpenSidePanel()?.cancel();
        const edit = {
            element, isNew, original: element, before: snapshotOf(element), index: this.elements.indexOf(element),
            moved: false, hasError: false, timer: null, reload, extras: []
        };
        edit.panel = openSidePanel({
            title, icon, width: 380, storageKey: 'wb_data_panel_width',
            onConfirm: () => this._commitElementEdit(),
            onCancel: () => this._cancelElementEdit(),
            onClose: () => {
                clearTimeout(edit.timer);
                edit.element.isEditing = false;
                if (this._elementEdit === edit) this._elementEdit = null;
                this._previewElements = null;
                this._clearPendingElementDialog(edit.element);
                this._refreshUI();
            }
        });
        element.isEditing = true;      // hides the handles and the placeholder text
        this._elementEdit = edit;
        this._panelOpenedAt = Date.now();
        this._pendingElementDialogElement = element;
        this.toolbar.setTool('select');
        this.selectionManager.select(element);
        const showResult = result => {
            edit.panel.setStatus(result.error || result.status || '', result.error ? 'error' : result.warning ? 'warning' : '');
            edit.field?.setError(result.error ? result.line || 0 : 0);
        };
        edit.preview = () => {
            clearTimeout(edit.timer);
            edit.timer = null;
            const result = update(edit);
            edit.hasError = Boolean(result.error);
            showResult(result);
            this._previewElements = edit.extras;
            if (!result.error && !result.empty) {
                this._updateConnectedLines([edit.element.id]);
                this._fitView([edit.element, ...edit.extras], { reveal: true });
            }
            this.renderer.markDirty();
            return result;
        };
        edit.schedule = () => {
            clearTimeout(edit.timer);
            edit.timer = setTimeout(edit.preview, PREVIEW_DELAY_MS);
        };
        edit.isUnchanged = () => draft() === edit.initialDraft;
        mount(edit);
        edit.initialDraft = draft();
        edit.field?.focus();
        if (isNew) edit.field?.input.select();
        this._updatePanels();
        this._fitView([element], { reveal: true });
        return edit;
    }

    /** Close the open editor and keep its result as one undo step. Returns false to stay open. */
    _commitElementEdit({ force = false } = {}) {
        const edit = this._elementEdit;
        if (!edit || !this.elements.includes(edit.element)) return true;     // gone, e.g. imported again as another type
        const restore = () => this._placeElementState(edit.original, edit.element, edit.before, edit.index);
        if (!edit.isNew && edit.isUnchanged()) {
            // A preview rebuilds the element; put back labels and positions the text does not hold.
            if (!edit.moved) {
                restore();
                edit.extras = [];       // of an input that is not there any more
            } else if (edit.timer) edit.preview();
        } else {
            const result = edit.preview();
            if (result.error && !force) {
                edit.field?.input.focus({ preventScroll: true });
                return false;
            }
            if (result.empty || (result.error && edit.isNew && !edit.element.inputText)) {
                if (!edit.isNew) {
                    this.history.push({ description: `Delete ${edit.element.type}`, undo: restore, redo: () => this._deleteElement(edit.original) });
                }
                this._deleteElement(edit.element);
                return true;
            }
        }
        const { element, original, before, index, isNew, extras } = edit;
        const addExtras = () => {
            const present = new Set(this.elements.map(({ id }) => id));
            this.elements.splice(this.elements.indexOf(element) + 1, 0, ...extras.filter(({ id }) => !present.has(id)));
            this.layerManager._reindex();
        };
        if (extras.length) addExtras();
        if (isNew) this.history.pushAdd(this, [element, ...extras]);
        else if (extras.length) {
            const after = snapshotOf(element), added = new Set(extras.map(({ id }) => id));
            this.history.push({
                description: `Edit ${element.type}`,
                undo: () => {
                    this.elements = this.elements.filter(({ id }) => !added.has(id));
                    this.selectionManager.selectedElements = this.selectionManager.selectedElements.filter(({ id }) => !added.has(id));
                    restore();
                },
                redo: () => {
                    this._placeElementState(element, original, after, index);
                    addExtras();
                }
            });
        } else {
            const after = snapshotOf(element);
            if (element !== original || JSON.stringify(after) !== JSON.stringify(before)) {
                this.history.push({
                    description: `Edit ${element.type}`, undo: restore,
                    redo: () => this._placeElementState(element, original, after, index)
                });
            }
        }
        this._updateConnectedLines([element.id]);
        this.selectionManager.select(element);
        if (extras.length) this.selectionManager.selectedElements = [element, ...extras];
        this._fitView([element, ...extras], { reveal: true, animate: false });
        return true;
    }

    _cancelElementEdit() {
        const edit = this._elementEdit;
        if (!edit || !this.elements.includes(edit.element)) return;
        if (edit.isNew) this._deleteElement(edit.element);
        else this._placeElementState(edit.original, edit.element, edit.before, edit.index);
    }

    /** Is `element` open in the editor? Then a change made to it on the canvas is part of that edit: saved or undone with it. */
    _joinOpenEdit(element) {
        const edit = this._elementEdit;
        if (edit?.element !== element) return false;
        edit.moved = true;
        return !edit.hasError && edit.reload(edit) === false ? 'refused' : true;
    }

    /** Put `element` on the board in `state`, taking the place of `current` (often the same element). */
    _placeElementState(element, current, state, index) {
        const at = this.elements.indexOf(current);
        if (current !== element && at >= 0) {
            this.elements.splice(at, 1);
            this.selectionManager.selectedElements = this.selectionManager.selectedElements.map(item => item === current ? element : item);
        }
        this._restoreElementSnapshot(element, state, at >= 0 ? at : index);
        this.renderer.markDirty();
    }

    /** Replace the edited element by one of another type; the id, the look and the place stay. */
    _swapEditedElement(edit, replacement) {
        const { element } = edit;
        for (const key of ['id', 'rotation', 'color', 'fillColor', 'opacity', 'saturation', 'strokeWidth', 'zIndex', 'hidden', 'locked']) {
            replacement[key] = element[key];
        }
        if (customLayerName(element)) Object.assign(replacement, { label: element.label, labelIsCustom: element.labelIsCustom });
        replacement.x = element.x + (element.width - replacement.width) / 2;
        replacement.y = element.y;
        this.elements.splice(this.elements.indexOf(element), 1, replacement);
        this.selectionManager.selectedElements = this.selectionManager.selectedElements.map(item => item === element ? replacement : item);
        element.isEditing = false;
        replacement.isEditing = true;
        edit.element = this._pendingElementDialogElement = replacement;
    }

    // ── Matrix, stack, queue ─────────────────────────────

    /** Create a matrix/stack/queue centred on a point and open its editor. */
    _createDataStructure(type, wx, wy) {
        const Cls = { matrix: MatrixElement, stack: StackElement, queue: QueueElement }[type];
        const element = new Cls(wx, wy);
        this._applyInheritedColor(element);
        element.strokeWidth = this.settings.defaultStrokeWidth || 2;
        this.elements.push(element);
        this.layerManager._reindex();
        this._showDataStructureDialog(element, true);
    }

    _showDataStructureDialog(element, isNew = false) {
        const isMatrix = element.type === 'matrix';
        if (isMatrix && isNew) element.indexBase = this._usualIndexBase();
        const { title, icon } = {
            matrix: { title: '矩陣', icon: 'grid_on' }, stack: { title: '堆疊', icon: 'layers' }, queue: { title: '佇列', icon: 'view_column' }
        }[element.type];
        let field, rowsInput, colsInput;
        // A new matrix starts as the empty grid that was drawn; typing one character fills that grid.
        const grid = isMatrix ? { rows: element.rows || 3, cols: element.cols || 3 } : null;
        const describe = () => isMatrix ? `${element.rows} × ${element.cols}` : `項目 ${element.items.length}`;
        this._openElementEditor(element, {
            title, icon, isNew,
            draft: () => field.value,
            mount: edit => {
                field = edit.field = createDataTextArea({
                    value: element.inputText || (isNew && isMatrix ? `${grid.rows}x${grid.cols}` : ''), label: `${title}內容`, showBlanks: true, onInput: edit.schedule,
                    placeholder: isMatrix ? '1 2 3\n4 5 6' : '1 2 3 4 5'
                });
                edit.panel.body.append(field.root);
                edit.panel.setStatus(isEmptyDataStructureInput(field.value) ? '' : describe());
                if (!isMatrix) return;
                const setText = text => { field.value = text; edit.preview(); field.input.focus({ preventScroll: true }); };
                const size = (label, value) => h('input', { type: 'number', min: 1, max: 200, value, 'aria-label': label });
                rowsInput = size('列數', element.rows || 3);
                colsInput = size('行數', element.cols || 3);
                const fill = h('input', { type: 'text', value: '0', maxLength: 32, 'aria-label': '填入的值' });
                edit.panel.body.append(h('div', { className: 'editor-row' },
                    h('span', { className: 'editor-field' }, rowsInput, h('span', {}, '×'), colsInput),
                    h('label', { className: 'editor-field' }, h('span', {}, '填入'), fill),
                    h('button', {
                        type: 'button', className: 'editor-toggle',
                        onclick: () => {
                            const [rows, cols] = [rowsInput, colsInput].map(input => Math.max(1, Math.min(200, Math.floor(Number(input.value)) || 1)));
                            if (rows * cols > 10000) { edit.panel.setStatus('矩陣上限為 200 × 200，最多 10,000 格。', 'error'); return; }
                            const row = Array(cols).fill(formatDataToken(fill.value)).join(' ');
                            setText(Array(rows).fill(row).join('\n'));
                        }
                    }, '產生')));
                // "3 4" above three rows of four: the header of a contest input, not data.
                edit.headerButton = h('button', {
                    type: 'button', className: 'editor-toggle', hidden: true,
                    onclick: () => setText(field.value.replace(/^\s*[^\n]*\n/, ''))
                }, '移除第一行的尺寸');
                edit.panel.body.append(edit.headerButton);
            },
            update: edit => {
                const text = field.value;
                if (edit.headerButton) edit.headerButton.hidden = !hasMatrixHeader(text);
                if (isEmptyDataStructureInput(text)) return { empty: true, status: '' };
                if (isMatrix && [...text.trim()].length <= 1) Object.assign(element, grid);
                // Marks of rows that were only missing while typing come back.
                const marks = element.highlights;
                if (isMatrix && !isNew) element.highlights = { ...edit.before.highlights };
                const error = element.setFromText(text);
                if (error) element.highlights = marks;
                if (error) return { error, line: Number(/第 (\d+) 行/.exec(error)?.[1]) || 0 };
                if (!element.width && !element.height) return { empty: true };
                if (rowsInput) { rowsInput.value = element.rows; colsInput.value = element.cols; }
                return { status: describe() };
            }
        });
    }

    /** One value for every selected cell, or one value per cell. */
    _editSelectedMatrixCells(element) {
        if (!element || element.type !== 'matrix' || element.locked || this.cloudBoards?.isReadOnly ||
            !element.selectedCells || element.selectedCells.size < 2) return;
        const cells = [...element.selectedCells].map(key => String(key).split(',').map(Number))
            .filter(([row, col]) => element.data[row]?.[col] !== undefined)
            .sort(([rowA, colA], [rowB, colB]) => rowA - rowB || colA - colB);
        if (cells.length < 2) return;
        const selected = new Set(element.selectedCells);
        const original = element.data.map(row => [...row]);
        let field;
        this._openElementEditor(element, {
            title: `編輯選取的 ${cells.length} 格`, icon: 'grid_on',
            draft: () => field.value,
            mount: edit => {
                field = edit.field = createDataTextArea({
                    label: '輸入資料', showBlanks: true, onInput: edit.schedule, placeholder: '0'
                });
                edit.panel.body.append(field.root);
                edit.panel.setStatus(`輸入 1 個值套用全部，或輸入 ${cells.length} 個值。`);
            },
            update: () => {
                const values = splitDataTokens(field.value, { multiline: true });
                const data = original.map(row => [...row]);
                const valid = values.length === 1 || values.length === cells.length;
                if (values.length && !valid) return { error: `輸入 1 個值套用全部，或輸入 ${cells.length} 個值。` };
                if (values.length) cells.forEach(([row, col], index) => { data[row][col] = values[values.length === 1 ? 0 : index]; });
                if (field.value.length > MAX_DATA_STRUCTURE_INPUT_LENGTH ||
                    element.getTextFromData(data).length > MAX_DATA_STRUCTURE_INPUT_LENGTH) return { error: '輸入資料不得超過 1 MB。' };
                element.data = data;
                element.updateTextFromData();
                element.selectedCells = new Set(selected);
                return { status: `已選取 ${cells.length} 格` };
            }
        });
    }
}

export function hasMatrixHeader(text) {
    const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const header = /^(\d+)[\s,]+(\d+)$/.exec(lines[0] || '');
    if (!header || lines.length - 1 !== Number(header[1])) return false;
    const cols = Number(header[2]);
    return lines.slice(1).every(line => splitDataTokens(line).length === cols || [...line].length === cols);
}
