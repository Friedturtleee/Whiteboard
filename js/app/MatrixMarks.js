/**
 * Colouring the selected cells of a matrix ("visited", "on the path"…), its row and column numbers and the entry to
 * its step-by-step algorithms. Marks are stored in `matrix.highlights` ({ 'r,c': '#rrggbb' }), a field boards always had.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { MARK_COLORS } from '../ui/palette.js';

const INDEX_KEY = 'wb_matrix_index';        // the last choice, for new matrices
const baseOf = text => ({ 0: 0, 1: 1 })[text] ?? null;

export class MatrixMarksModule {
    /** The only selected element, if it is a matrix that may be changed. */
    _markableMatrix() {
        const [matrix, other] = this.selectionManager.selectedElements;
        return matrix?.type === 'matrix' && !other && !matrix.locked && !this.cloudBoards?.isReadOnly ? matrix : null;
    }

    /** Called whenever the selection of the matrix or of its cells changes. */
    _updateMatrixMarkControls() {
        const row = document.getElementById('matrix-marks');
        if (!row) return;
        if (!row.childElementCount) this._buildMatrixMarkControls(row);
        const matrix = this._markableMatrix(), cells = [...(matrix?.selectedCells || [])];
        const marked = Boolean(matrix && Object.keys(matrix.highlights).length);
        document.getElementById('play-matrix-algorithm').hidden = !matrix?.rows;
        document.getElementById('matrix-index').hidden = !matrix?.rows;
        document.getElementById('matrix-index-base').value = String(matrix?.indexBase ?? '');
        document.getElementById('matrix-marks-head').hidden = !cells.length && !marked;
        document.getElementById('clear-matrix-marks').hidden = !marked;
        row.hidden = document.getElementById('matrix-marks-label').hidden = !cells.length;
        for (const button of row.children) {
            const active = cells.length > 0 && cells.every(key => matrix.highlights[key] === button.dataset.mark);
            button.classList.toggle('selected', active);
            button.setAttribute('aria-pressed', String(active));
        }
    }

    _buildMatrixMarkControls(row) {
        for (const { hex, name } of MARK_COLORS) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'color-swatch';
            button.dataset.mark = hex;
            button.style.setProperty('--swatch', hex);
            button.style.setProperty('--swatch-mark', '#1e1e1e');
            button.title = name;
            button.setAttribute('aria-label', name);
            button.addEventListener('click', () => this._markSelectedCells(hex));
            row.append(button);
        }
        document.getElementById('clear-matrix-marks').addEventListener('click', () => {
            const matrix = this._markableMatrix();
            if (matrix) this._setMatrixMarks(matrix, {});
        });
        document.getElementById('play-matrix-algorithm').addEventListener('click', () => {
            const matrix = this._markableMatrix();
            if (matrix) this.algorithmPlayer.open(matrix, { near: matrix._activeCellKey });
        });
        document.getElementById('matrix-index-base').addEventListener('change', event => {
            const matrix = this._markableMatrix(), base = baseOf(event.target.value);
            if (!matrix || matrix.indexBase === base) return;
            this._setMatrixIndices(matrix, base);
            try { localStorage.setItem(INDEX_KEY, event.target.value); } catch { /* private mode */ }
        });
    }

    /** What was chosen last: whoever counts from 0 does so in the next matrix too. */
    _usualIndexBase() {
        try { return baseOf(localStorage.getItem(INDEX_KEY)); } catch { return null; }
    }

    _setMatrixIndices(matrix, base) {
        const before = matrix.indexBase;
        const apply = value => {
            matrix.indexBase = value;
            this._updateMatrixMarkControls();
            this.algorithmPlayer?.refresh();        // its sentences count the same way
            this.renderer.markDirty();
        };
        apply(base);
        this.history.push({ description: 'Matrix indices', undo: () => apply(before), redo: () => apply(base) });
        this._autosave();
    }

    /** Colour the selected cells; when all of them already have this colour, clear it. */
    _markSelectedCells(color) {
        const matrix = this._markableMatrix(), cells = [...(matrix?.selectedCells || [])];
        if (!cells.length) return;
        const marks = { ...matrix.highlights }, clear = cells.every(key => marks[key] === color);
        for (const key of cells) {
            if (clear) delete marks[key];
            else marks[key] = color;
        }
        this._setMatrixMarks(matrix, marks);
    }

    /** Replace all marks of a matrix, as one undo step. */
    _setMatrixMarks(matrix, marks) {
        const before = matrix.highlights;
        const apply = value => {
            matrix.highlights = { ...value };
            this._updateMatrixMarkControls();
            this.renderer.markDirty();
        };
        apply(marks);
        this.history.push({ description: 'Mark matrix cells', undo: () => apply(before), redo: () => apply(marks) });
        this._autosave();
    }
}
