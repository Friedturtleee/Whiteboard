/**
 * Matrix / Stack / Queue cell selection, keyboard navigation, clipboard and batch edits.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { MATRIX_CLIPBOARD_TYPE, encodeMatrixClipboard, planMatrixPaste } from '../core/MatrixClipboard.js';
import { MAX_DATA_STRUCTURE_INPUT_LENGTH } from './constants.js';

export class MatrixCellsModule {
    /** Clear all cell/item selections from every data structure element. */
    _clearAllCellSelections() {
        let dirty = false;
        for (const el of this.elements) {
            if (el.selectedCells && el.selectedCells.size > 0) { el.selectedCells.clear(); dirty = true; }
            if (el.selectedCells) el._lastCellKey = el._activeCellKey = null;
            if (el.selectedIndices && el.selectedIndices.size > 0) { el.selectedIndices.clear(); dirty = true; }
        }
        if (dirty) this.renderer.markDirty();
    }

    /** Only an object that is selected alone has selected cells. Any other would still show a frame that no key reaches. */
    _dropStrayCellSelections() {
        const [only, other] = this.selectionManager.selectedElements;
        for (const el of this.elements) {
            if (el === only && !other) continue;
            if (el.selectedCells?.size) {
                el.selectedCells.clear();
                el._lastCellKey = el._activeCellKey = null;
            }
            if (el.selectedIndices?.size) {
                el.selectedIndices.clear();
                el._lastItemIdx = -1;
            }
        }
    }

    /** Returns false when all of them were selected already. */
    _selectAllCells(matrix) {
        if (matrix.selectedCells.size >= matrix.rows * matrix.cols) return false;
        matrix.selectedCells = new Set(matrix.data.flatMap((row, r) => row.map((_, c) => `${r},${c}`)));
        this._refreshUI();
        return true;
    }

    _updateMatrixCellSelection(wx, wy) {
        const drag = this._matrixCellSelection;
        if (!drag) return;
        const el = drag.element;
        if (el.locked || el.hidden || !this.elements.includes(el) || !el.rows || !el.cols) {
            this._matrixCellSelection = null;
            return;
        }
        const point = el.toLocalPoint(wx, wy);
        const row = Math.max(0, Math.min(el.rows - 1, Math.floor((point.y - el.y - 10) / el.cellSize)));
        const col = Math.max(0, Math.min(el.cols - 1, Math.floor((point.x - el.x - 10) / el.cellSize)));
        const key = `${row},${col}`;
        if (key === drag.endKey) return;
        drag.endKey = key;
        el.selectedCells = new Set(drag.baseCells);
        for (let r = Math.min(drag.row, row); r <= Math.max(drag.row, row); r++) {
            for (let c = Math.min(drag.col, col); c <= Math.max(drag.col, col); c++) {
                el.selectedCells.add(`${r},${c}`);
            }
        }
        el._lastCellKey = `${drag.row},${drag.col}`;
        el._activeCellKey = key;
        this.propertyPanel.update({ selectionOnly: true });
        this.renderer.markDirty();
    }

    _deleteSelectedMatrixCells(el) {
        if (!el || el.locked) return;
        if (!el.selectedCells || el.selectedCells.size === 0) return;
        const selectedKeys = [...el.selectedCells].filter(key => {
            const [row, col] = String(key).split(',').map(Number);
            return Number.isInteger(row) && Number.isInteger(col) &&
                row >= 0 && row < el.rows && col >= 0 && col < el.cols &&
                Array.isArray(el.data[row]) && col < el.data[row].length;
        });
        if (selectedKeys.length === 0) {
            el.selectedCells.clear();
            return;
        }

        // Nothing to clear: let go of the cells, so that Delete once more removes the matrix itself.
        if (selectedKeys.every(key => { const [r, c] = key.split(',').map(Number); return /^\u3000?$/.test(el.data[r][c] ?? ''); })) {
            el.selectedCells.clear();
            el._lastCellKey = null;
            this._refreshUI();
            return;
        }

        const oldData = el.data.map(row => [...row]);
        const oldHighlights = { ...el.highlights };

        // Delete clears only the selected values. Row and column removal is
        // reserved for the explicit grid controls so an empty cell never
        // changes the shape of the matrix. The cells stay selected: the next
        // thing typed is their new value.
        for (const key of selectedKeys) {
            const [r, c] = key.split(',').map(Number);
            el.data[r][c] = '';
        }
        el.updateTextFromData();

        const newData = el.data.map(row => [...row]);
        const applyMatrixState = (data, highlights) => {
            // The cells stay selected here too: a digit typed after an undo is a value, not a tool.
            el.data = data.map(row => [...row]);
            el.highlights = { ...highlights };
            el.updateTextFromData();
        };

        this.history.push({
            description: 'Delete matrix cells',
            undo: () => {
                applyMatrixState(oldData, oldHighlights);
                this.renderer.markDirty();
            },
            redo: () => {
                applyMatrixState(newData, oldHighlights);
                this.renderer.markDirty();
            }
        });
        this._refreshUI();
    }

    _applyMatrixCellValues(el, cells, values) {
        const oldData = el.data.map(row => [...row]);
        // Cells beyond the edge (a larger pasted block) make the matrix grow.
        const rowCount = Math.max(oldData.length, ...cells.map(([row]) => row + 1));
        const colCount = Math.max(el.cols, ...cells.map(([, col]) => col + 1));
        const newData = Array.from({ length: rowCount }, (_, row) =>
            Array.from({ length: colCount }, (_, col) => oldData[row]?.[col] ?? ''));
        cells.forEach(([row, col], index) => {
            newData[row][col] = values.length === 1 ? values[0] : values[index];
        });
        if (cells.every(([row, col]) => oldData[row]?.[col] === newData[row][col])) return null;
        const newText = el.getTextFromData(newData);
        if (newText.length > MAX_DATA_STRUCTURE_INPUT_LENGTH) return '輸入資料不得超過 1 MB。已保留原值。';
        const apply = data => {
            el.data = data.map(row => [...row]);
            if (el.rows !== data.length || el.cols !== data[0].length) {
                el.rows = data.length; el.cols = data[0].length;
                el.selectedCells = new Set();
                el._updateSize();
                this._updateConnectedLines([el.id]);
            }
            el.updateTextFromData(); this.renderer.markDirty();
        };
        apply(newData);
        this.history.push({
            description: 'Batch Edit Matrix Cells',
            undo: () => apply(oldData), redo: () => apply(newData)
        });
        return null;
    }

    _selectedMatrixWithCells() {
        const selected = this.selectionManager.selectedElements;
        const el = selected.length === 1 ? selected[0] : null;
        if (el?.type !== 'matrix' || el.locked || el.hidden || !el.selectedCells?.size) return null;
        return el;
    }

    _matrixClipboardTarget() {
        const el = this._selectedMatrixWithCells();
        if (!el) return null;
        const cells = [...el.selectedCells].map(key => key.split(',').map(Number))
            .filter(([row, col]) => Number.isInteger(row) && Number.isInteger(col) &&
                row >= 0 && col >= 0 && row < el.rows && col < el.cols)
            .sort(([r1, c1], [r2, c2]) => r1 - r2 || c1 - c2);
        return cells.length ? { el, cells } : null;
    }

    _bindMatrixClipboard() {
        const target = event => {
            if (event.defaultPrevented || this._pendingElementDialogElement ||
                event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return null;
            return this._matrixClipboardTarget();
        };
        for (const type of ['copy', 'cut']) document.addEventListener(type, event => {
            const selected = target(event);
            if (!selected || !event.clipboardData || (type === 'cut' && this.cloudBoards?.isReadOnly)) return;
            const data = encodeMatrixClipboard(selected.el, selected.cells);
            event.clipboardData.setData('text/plain', data.text);
            event.clipboardData.setData(MATRIX_CLIPBOARD_TYPE, data.structured);
            this._clipboard = null;
            event.preventDefault();
            if (type === 'cut') this._deleteSelectedMatrixCells(selected.el);
        });
        document.addEventListener('paste', event => {
            const selected = target(event);
            if (!selected || !event.clipboardData || this.cloudBoards?.isReadOnly) return;
            event.preventDefault();
            const text = event.clipboardData.getData('text/plain');
            if (!text) return;
            if (text.length > MAX_DATA_STRUCTURE_INPUT_LENGTH) {
                this._toast('貼上資料不得超過 1 MB。'); return;
            }
            const { el } = selected;
            const plan = planMatrixPaste(el, selected.cells, text, event.clipboardData.getData(MATRIX_CLIPBOARD_TYPE));
            if (plan.error) { this._toast(plan.error); return; }
            const { cells, values } = plan;
            if (!values.length) return;
            const error = this._applyMatrixCellValues(el, cells, values);
            if (error) { this._toast(error); return; }
            el.selectedCells = new Set(cells.map(([r, c]) => `${r},${c}`));
            el._lastCellKey = el._activeCellKey = `${cells[0][0]},${cells[0][1]}`;
            this._refreshUI();
        });
    }

    _navigateMatrixCells(el, event) {
        const deltas = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
        if (!deltas[event.key] && !['Home', 'End', 'Tab'].includes(event.key)) return false;
        const focusKey = [el._activeCellKey, el._lastCellKey].find(key => el.selectedCells.has(key)) || el.selectedCells.values().next().value;
        let [row, col] = focusKey.split(',').map(Number);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= el.rows || col >= el.cols) return false;
        const previousKey = `${row},${col}`;
        const jump = event.ctrlKey || event.metaKey;
        if (jump && event.key === 'Tab') return false;
        if (deltas[event.key]) {
            // As seen on the screen, also when the matrix is turned by 90°.
            const [down, right] = deltas[event.key], turn = Math.round((el.rotation || 0) / (Math.PI / 2)) * (Math.PI / 2);
            const cos = Math.round(Math.cos(turn)), sin = Math.round(Math.sin(turn));
            const dr = cos * down - sin * right, dc = cos * right + sin * down;
            row = jump && dr ? (dr < 0 ? 0 : el.rows - 1) : Math.max(0, Math.min(el.rows - 1, row + dr));
            col = jump && dc ? (dc < 0 ? 0 : el.cols - 1) : Math.max(0, Math.min(el.cols - 1, col + dc));
        } else if (event.key === 'Tab') {
            const index = row * el.cols + col + (event.shiftKey ? -1 : 1);
            if (index < 0 || index >= el.rows * el.cols) return false;
            row = Math.floor(index / el.cols); col = index % el.cols;
        } else {
            col = event.key === 'Home' ? 0 : el.cols - 1;
            if (jump) row = event.key === 'Home' ? 0 : el.rows - 1;
        }
        event.preventDefault();
        const key = `${row},${col}`;
        if (event.shiftKey && event.key !== 'Tab') {
            const anchorKey = el._lastCellKey && el.selectedCells.has(el._lastCellKey) ? el._lastCellKey : previousKey;
            const [anchorRow, anchorCol] = anchorKey.split(',').map(Number);
            el._lastCellKey = anchorKey;
            el.selectedCells.clear();
            for (let r = Math.min(anchorRow, row); r <= Math.max(anchorRow, row); r++) {
                for (let c = Math.min(anchorCol, col); c <= Math.max(anchorCol, col); c++) el.selectedCells.add(`${r},${c}`);
            }
        } else {
            el.selectedCells = new Set([key]); el._lastCellKey = key;
        }
        el._activeCellKey = key;
        const panned = this._revealMatrixCell(el, row, col);
        this.propertyPanel.update({ selectionOnly: true });
        this.renderer.markDirty();
        if (panned) this._autosave();
        return true;
    }

    _revealMatrixCell(el, row, col) {
        const x = el.x + 10 + col * el.cellSize, y = el.y + 10 + row * el.cellSize;
        const points = [[x, y], [x + el.cellSize, y], [x, y + el.cellSize], [x + el.cellSize, y + el.cellSize]]
            .map(([px, py]) => el.toWorldPoint(px, py)).map(p => this.camera.worldToScreen(p.x, p.y));
        const left = Math.min(...points.map(p => p.x)), right = Math.max(...points.map(p => p.x));
        const top = Math.min(...points.map(p => p.y)), bottom = Math.max(...points.map(p => p.y));
        const area = this._getCanvasWorkArea();
        const shift = (min, max, start, size) => max - min > size ? start + size / 2 - (min + max) / 2
            : min < start ? start - min : max > start + size ? start + size - max : 0;
        const dx = shift(left, right, area.x, area.width), dy = shift(top, bottom, area.y, area.height);
        if (dx || dy) this.camera.pan(dx, dy);
        return Boolean(dx || dy);
    }

    _deleteSelectedItems(el) {
        if (!el || el.locked) return;
        if (!el.selectedIndices || el.selectedIndices.size === 0) return;

        const oldItems = [...el.items];
        const oldText = el.inputText;
        const oldHighlights = { ...el.highlights };
        const oldElementIndex = this.elements.indexOf(el);

        // Sort descending so splicing doesn't shift indices
        const indices = [...el.selectedIndices]
            .filter(idx => Number.isInteger(idx) && idx >= 0 && idx < el.items.length)
            .sort((a, b) => b - a);
        if (indices.length === 0) {
            el.selectedIndices.clear();
            el._lastItemIdx = -1;
            return;
        }
        for (const idx of indices) {
            el.items.splice(idx, 1);
        }
        const removed = new Set(indices);
        const nextHighlights = {};
        for (const [key, color] of Object.entries(oldHighlights)) {
            const index = Number(key);
            if (!Number.isInteger(index) || index < 0 || removed.has(index)) continue;
            const shift = indices.reduce((count, removedIndex) =>
                count + (removedIndex < index ? 1 : 0), 0);
            nextHighlights[index - shift] = color;
        }
        el.highlights = nextHighlights;
        // The item that takes the place is selected: Delete once more must not remove the whole object.
        const next = Math.min(indices.at(-1), el.items.length - 1);
        el.selectedIndices = new Set(next < 0 ? [] : [next]);
        el._lastItemIdx = next;
        el._updateSize();
        if (typeof el.updateTextFromData === 'function') {
            el.updateTextFromData();
        } else {
            el.inputText = el.items.join(' ');
        }

        const newItems = [...el.items];
        const newText = el.inputText;
        const newHighlights = { ...el.highlights };
        const newPresent = newItems.length > 0;
        const applyItemState = (items, text, highlights, present, selected) => {
            if (present && !this._putBack(el, oldElementIndex)) return;
            el.items = [...items];
            el.inputText = text;
            el.highlights = { ...highlights };
            el.selectedIndices = new Set(this.selectionManager.isSelected(el) ? selected : []);
            el._lastItemIdx = -1;
            el._updateSize();
            if (present) this._updateConnectedLines([el.id]);
            else this._deleteElement(el);
        };

        this.history.push({
            description: 'Delete items',
            undo: () => {
                applyItemState(oldItems, oldText, oldHighlights, true, indices);
                this.renderer.markDirty();
            },
            redo: () => {
                applyItemState(newItems, newText, newHighlights, newPresent, next < 0 ? [] : [next]);
                this.renderer.markDirty();
            }
        });
        // Auto-delete element if completely empty
        if (newPresent) this._updateConnectedLines([el.id]);
        else this._deleteElement(el);
        this._refreshUI();
    }
}
