/**
 * Buttons in the property panel that change the data without the editor: push and pop on a stack or queue, and
 * inserting or deleting the rows and columns of the selected cells of a matrix. Each press is one undo step.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { splitDataTokens } from '../core/DataTokens.js';
import { isImeKey } from '../core/InputMethod.js';
import { getOpenSidePanel } from '../ui/SidePanel.js';
import { MAX_DATA_STRUCTURE_INPUT_LENGTH } from './constants.js';

const FIELDS = { matrix: ['data', 'rows', 'cols', 'highlights'], stack: ['items', 'highlights'], queue: ['items', 'highlights'] };
const MAX_ITEMS = 10000;

/** The point of an object that stays where it is while it grows: a stack stands, a queue begins on the left. */
const anchorOf = el => el.type === 'stack' ? el.toWorldPoint(el.x + el.width / 2, el.y + el.height)
    : el.type === 'queue' ? el.toWorldPoint(el.x, el.y + el.height / 2) : el.toWorldPoint(el.x, el.y);

export class DataActionsModule {
    _bindDataActions() {
        const value = document.getElementById('push-value');
        if (!value) return;
        const push = () => {
            const el = this._dataTarget('stack', 'queue');
            if (el && value.value.trim() && this._pushItems(el, value.value)) value.value = '';
            value.focus();
        };
        value.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== 'Escape' || isImeKey(event)) return;
            event.preventDefault();
            if (event.key === 'Enter') push();
            else this.canvas.focus({ preventScroll: true });
        });
        document.getElementById('push-item').addEventListener('click', push);
        document.getElementById('pop-item').addEventListener('click', () => {
            const el = this._dataTarget('stack', 'queue');
            if (el) this._popItem(el);
        });
        for (const button of document.querySelectorAll('#matrix-grid-actions button')) {
            button.addEventListener('click', () => {
                const matrix = this._dataTarget('matrix');
                if (matrix) this._changeGrid(matrix, button.dataset.axis, button.dataset.do);
            });
        }
    }

    /** The only selected object, if its data may be changed now. An open editor is confirmed first. */
    _dataTarget(...types) {
        const [el, other] = this.selectionManager.selectedElements;
        if (!types.includes(el?.type) || other || el.locked || this.cloudBoards?.isReadOnly) return null;
        this._finishInlineEditing();
        const panel = getOpenSidePanel();
        return panel && !panel.confirm() ? null : el;
    }

    /** Called with the rest of the property panel. */
    _updateDataActions(el) {
        const isSequence = ['stack', 'queue'].includes(el?.type), sequence = document.getElementById('sequence-actions');
        if (!sequence) return;
        sequence.hidden = !isSequence;
        if (this._pushTarget !== el) document.getElementById('push-value').value = '';       // meant for the object before
        this._pushTarget = el;
        if (isSequence) document.getElementById('pop-item').disabled = !el.items.length;
        const grid = document.getElementById('matrix-grid-actions');
        grid.hidden = el?.type !== 'matrix' || !el.selectedCells.size;
        if (grid.hidden) return;
        for (const axis of ['row', 'col']) {
            grid.querySelector(`[data-axis="${axis}"][data-do="delete"]`).disabled =
                this._selectedLines(el, axis).length >= (axis === 'row' ? el.rows : el.cols);
        }
    }

    /** One undo step for a change of the values and the size. `change` returns an error message, or nothing. */
    _changeData(el, description, change) {
        const take = () => structuredClone(Object.fromEntries([...FIELDS[el.type], 'inputText', 'x', 'y'].map(name => [name, el[name]])));
        const apply = state => {
            const { inputText, ...fields } = structuredClone(state);
            Object.assign(el, fields);
            el._updateSize();
            el.inputText = inputText;
            if (el.type === 'matrix') el.selectedCells = new Set([...el.selectedCells].filter(key => {
                const [row, col] = key.split(',').map(Number);
                return row < el.rows && col < el.cols;
            }));
            else el.selectedIndices = new Set([...el.selectedIndices].filter(index => index < el.items.length));
            this._updateConnectedLines([el.id]);
            this.renderer.markDirty();
        };
        const before = take(), anchor = anchorOf(el);
        const error = change() || (el.inputText.length > MAX_DATA_STRUCTURE_INPUT_LENGTH ? '輸入資料不得超過 1 MB。已保留原值。' : '');
        if (error) {
            apply(before);
            this._toast(error, 4000);
            return false;
        }
        const moved = anchorOf(el);
        el.x += anchor.x - moved.x;
        el.y += anchor.y - moved.y;
        const after = take();
        this.history.push({ description, undo: () => apply(before), redo: () => apply(after) });
        this._updateConnectedLines([el.id]);
        this._refreshUI();
        return true;
    }

    /** "5" or several values at once, as in the editor. */
    _pushItems(el, text) {
        const values = splitDataTokens(text, { multiline: true });
        if (!values.length) return false;
        return this._changeData(el, 'Push', () => {
            if (el.items.length + values.length > MAX_ITEMS) return '最多輸入 10,000 項。';
            el.items.push(...values);
            el._updateSize();
            el.updateTextFromData();
            return '';
        });
    }

    /** The top of a stack, the front of a queue. */
    _popItem(el) {
        if (el.items.length) this._changeData(el, 'Pop', () => { if (el.type === 'stack') el.pop(); else el.dequeue(); });
    }

    /** Rows or columns with a selected cell, from the first to the last. */
    _selectedLines(matrix, axis) {
        return [...new Set([...matrix.selectedCells].map(key => Number(key.split(',')[axis === 'row' ? 0 : 1])))].sort((a, b) => a - b);
    }

    /** axis: 'row' or 'col'; action: 'before', 'after' (an empty line beside the selected cells) or 'delete'. */
    _changeGrid(matrix, axis, action) {
        const lines = this._selectedLines(matrix, axis), isRow = axis === 'row';
        if (!lines.length || (action === 'delete' && lines.length >= (isRow ? matrix.rows : matrix.cols))) return;
        const [other] = this._selectedLines(matrix, isRow ? 'col' : 'row');
        let line = lines[0];
        this._changeData(matrix, 'Change matrix size', () => {
            if (action === 'delete') {
                for (const index of [...lines].reverse()) matrix[isRow ? 'deleteRow' : 'deleteCol'](index);
                line = Math.min(line, (isRow ? matrix.rows : matrix.cols) - 1);
            } else {
                line = action === 'before' ? lines[0] : lines.at(-1) + 1;
                if (!matrix[isRow ? 'insertRow' : 'insertCol'](line - 1)) return '矩陣上限為 200 × 200，最多 10,000 格。';
            }
            // The new cell is selected, so its value can be typed right away.
            matrix._activeCellKey = matrix._lastCellKey = isRow ? `${line},${other}` : `${other},${line}`;
            matrix.selectedCells = new Set([matrix._activeCellKey]);
            return '';
        });
    }
}
